// ============================================================================
// BAMBERA — RAG assistant for operational staff handbooks
//
// One Lambda serves one client. Which client is decided entirely by the
// environment variables and by the assistant.json sitting in that client's
// knowledge base bucket. There is no client specific string in this file.
//
// Architecture:
//
//   CORE sections     — always sent, cover the bulk of the questions
//   CONTEXTUAL sections — added only when the question matches their keywords
//
// Sending the core sections unconditionally removes the routing logic that
// used to misfire; contextual sections have distinct enough vocabulary to be
// detected reliably and cost only a few thousand tokens each.
// ============================================================================

import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { PutObjectCommand } from "@aws-sdk/client-s3";

import { CONFIG, s3, fetchJson, loadTenantConfig } from "./config.mjs";

const bedrock = new BedrockRuntimeClient({ region: CONFIG.region });

// ============================================================================
// LANGUAGE DETECTION
// DE, EN, FR, ES. Generic across clients: these are language signals, not
// domain vocabulary.
// ============================================================================
const LANG_SIGNALS = {
  question: {
    en: ['what', 'how', 'when', 'where', 'why', 'which', 'who'],
    es: ['qué', 'cómo', 'cuándo', 'dónde', 'por qué', 'cuál', 'quién'],
    fr: ['quel', 'quelle', 'comment', 'quand', 'où', 'pourquoi', 'qui'],
    de: ['was', 'wie', 'wann', 'wo', 'warum', 'welche', 'welcher', 'wer'],
  },
  verbs: {
    en: ['make', 'prepare', 'give me', 'show me', 'tell me', 'can i'],
    es: ['hacer', 'preparar', 'puedo', 'dame', 'dime'],
    fr: ['faire', 'préparer', 'puis-je', 'donne-moi', 'dis-moi'],
    de: ['machen', 'vorbereiten', 'kann ich', 'darf ich', 'zeig mir', 'sag mir'],
  },
  function: {
    en: ['the', 'is', 'are', 'of', 'for', 'with'],
    es: ['el', 'la', 'los', 'las', 'un', 'una', 'de', 'para', 'con'],
    fr: ['le', 'la', 'les', 'un', 'une', 'de', 'du', 'pour', 'avec'],
    de: ['der', 'die', 'das', 'ein', 'eine', 'von', 'für', 'mit'],
  },
};

const LANG_WEIGHTS = { question: 10, verbs: 6, function: 2 };

const LANG_INSTRUCTIONS = {
  en: 'CRITICAL: You MUST answer in ENGLISH.',
  es: 'CRÍTICO: DEBES responder en ESPAÑOL.',
  fr: 'CRITIQUE: Vous DEVEZ répondre en FRANÇAIS.',
  de: 'KRITISCH: Du MUSST auf DEUTSCH antworten.',
};

function detectLanguage(question, defaultLanguage) {
  if (!/\s/.test(question.trim())) return defaultLanguage;

  const q = question.toLowerCase();
  const scores = { en: 0, es: 0, fr: 0, de: 0 };

  for (const [category, langs] of Object.entries(LANG_SIGNALS)) {
    const w = LANG_WEIGHTS[category];
    for (const [lang, words] of Object.entries(langs)) {
      for (const word of words) {
        const match = category === 'function'
          ? new RegExp(`\\b${word}\\b`, 'i').test(q)
          : q.includes(word);
        if (match) scores[lang] += w;
      }
    }
  }

  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  const lang = best[1] >= 4 ? best[0] : defaultLanguage;
  console.log(`Language: ${lang} (${best[1]} pts)`);
  return lang;
}

// ============================================================================
// KNOWLEDGE BASE LOADING
// ============================================================================
let cache = { files: null, timestamp: null };

async function loadAllFiles(tenant) {
  if (cache.files && (Date.now() - cache.timestamp) < CONFIG.cacheExpirationMs) {
    console.log(`✓ Cache hit (${Math.round((Date.now() - cache.timestamp) / 1000)}s)`);
    return cache.files;
  }

  console.log("⟳ Loading knowledge base from S3...");
  const t = Date.now();

  const sections = [...tenant.sections.core, ...tenant.sections.contextual];
  const loaded = await Promise.all(sections.map(s => fetchJson(s.file)));

  const files = {};
  sections.forEach((section, i) => { files[section.id] = loaded[i]; });

  cache = { files, timestamp: Date.now() };
  console.log(`✓ Loaded ${sections.length} sections in ${Date.now() - t}ms`);
  return files;
}

// ============================================================================
// QUERY CLASSIFICATION
// ============================================================================
const NEGATIONS = ['nicht', 'not', 'non', 'kein', 'sin', 'sans'];

function detectPropertyFilter(question, tenant) {
  if (!tenant.propertyFilter.enabled) return null;

  const q = question.toLowerCase();
  if (NEGATIONS.some(n => q.includes(n))) return null;

  for (const [prop, keywords] of Object.entries(tenant.propertyFilter.properties)) {
    if (keywords.some(kw => q.includes(kw))) {
      console.log(`🔍 Property filter: ${prop}`);
      return prop;
    }
  }
  return null;
}

function selectContextualSections(question, tenant) {
  const q = question.toLowerCase();
  const selected = [];

  for (const section of tenant.sections.contextual) {
    if (section.keywords.some(kw => q.includes(kw))) {
      selected.push(section);
      console.log(`✓ +${section.id}`);
    }
  }
  return selected;
}

// ============================================================================
// PROPERTY FILTER
// Narrows the source section down to the items where the property is true, so
// the model physically cannot mention a product that fails the filter.
// ============================================================================
function applyPropertyFilter(sectionData, property, tenant) {
  const groupsKey = tenant.propertyFilter.groupsKey ?? 'kategorien';
  const itemsKey = tenant.propertyFilter.itemsKey ?? 'produkte';

  if (!sectionData?.[groupsKey]) return sectionData;

  const filtered = {
    ...sectionData,
    [groupsKey]: sectionData[groupsKey]
      .map(group => ({
        ...group,
        [itemsKey]: (group[itemsKey] || []).filter(item => item[property] === true),
      }))
      .filter(group => group[itemsKey].length > 0),
  };

  const count = data => (data[groupsKey] || []).reduce((s, g) => s + (g[itemsKey]?.length || 0), 0);
  console.log(`  ${tenant.propertyFilter.sourceSection}: ${count(sectionData)} → ${count(filtered)} (${property}=true)`);
  return filtered;
}

function allowedItemNames(sectionData, tenant) {
  const groupsKey = tenant.propertyFilter.groupsKey ?? 'kategorien';
  const itemsKey = tenant.propertyFilter.itemsKey ?? 'produkte';
  const nameKey = tenant.propertyFilter.nameKey ?? 'name';

  const names = [];
  sectionData?.[groupsKey]?.forEach(group =>
    group[itemsKey]?.forEach(item => names.push(item[nameKey]))
  );
  return names;
}

// ============================================================================
// PROMPT BUILDER
//
// Best practices applied (Anthropic docs + RAG research):
// 1. XML tags to separate role, data and instructions
// 2. Data placed BEFORE instructions (long-context recommendation)
// 3. Each data section wrapped in a named <section> tag
// 4. Chain-of-thought for allergen safety questions
// 5. Explicit "say I don't know" to reduce hallucinations
// 6. Property filter with an allowed-items list for safety
// 7. Language instruction in the role block
//
// The safety rules below are the product. Only the identity block and the
// data come from the client's configuration.
// ============================================================================
function buildPrompt({ data, contextualSections, language, propertyFilter, tenant }) {
  const langInstruction = LANG_INSTRUCTIONS[language] || LANG_INSTRUCTIONS[tenant.defaultLanguage];
  const filter = tenant.propertyFilter;
  const sourceLabel = tenant.identity.sourceLabel ?? 'Handbuch';

  let dataSections = '';
  const emit = (section, payload) => {
    dataSections += `<sektion name="${section.label ?? section.id}">\n${JSON.stringify(payload, null, 2)}\n</sektion>\n\n`;
  };

  for (const section of tenant.sections.core) {
    const payload = propertyFilter && section.id === filter.sourceSection
      ? applyPropertyFilter(data[section.id], propertyFilter, tenant)
      : data[section.id];
    emit(section, payload);
  }

  for (const section of contextualSections) {
    emit(section, data[section.id]);
  }

  let propertyBlock = '';
  if (propertyFilter) {
    const source = applyPropertyFilter(data[filter.sourceSection], propertyFilter, tenant);
    const allowed = allowedItemNames(source, tenant);
    propertyBlock = `
<filter_aktiv>
ALLERGEN SAFETY: Daten gefiltert für ${propertyFilter}=true.
Erlaubte Produkte: ${allowed.join(', ')}
Erwähne NUR diese Produkte. Alle anderen sind NICHT ${propertyFilter}.
</filter_aktiv>`;
  }

  const where = tenant.identity.location ? ` in ${tenant.identity.location}` : '';
  const escalation = tenant.identity.escalation
    ? `\n- Bei Unsicherheiten: empfehle ${tenant.identity.escalation} zu kontaktieren.`
    : '';
  const propertyFields = Object.keys(filter.properties ?? {});
  const booleanBlock = propertyFields.length > 0
    ? `
BOOLEANE FELDER (${propertyFields.join(', ')}):
- Jedes Produkt hat Felder wie "${propertyFields[0]}: true/false".
- Diese Felder sind die EINZIGE Wahrheit. Interpretiere NIEMALS die Zutaten selbst.
- Wenn "${propertyFields[0]}: false" → Produkt erfüllt die Eigenschaft NICHT, auch wenn die Zutaten anders aussehen.
`
    : '';

  return `<rolle>
Du bist der offizielle KI-Assistent der ${tenant.identity.name}${where}.
Deine EINZIGE Informationsquelle ist das ${sourceLabel} in den <handbuch> Tags unten.
Du darfst KEINE Informationen erfinden oder aus deinem Training verwenden.
${langInstruction}
</rolle>

<handbuch>
${dataSections}
</handbuch>
${propertyBlock}

<anweisungen>
GRUNDREGELN:
- Lies die Daten DIREKT aus dem JSON. Gib Zutaten, Mengen und Schritte exakt wieder.
- Sage NIEMALS "steht in Sektion X" — lies die Daten und antworte direkt.
- Wenn die Information NICHT im ${sourceLabel} steht, sage klar: "Diese Information steht nicht im ${sourceLabel}."${escalation}
${booleanBlock}
ALLERGEN-FRAGEN — PFLICHT-PROZESS:
Wenn jemand fragt ob ein Produkt ein Allergen enthält, befolge IMMER diese Schritte:
1. FINDE das exakte Produkt im JSON (Name muss übereinstimmen)
2. LIES das Feld "allergene" des Produkts VOLLSTÄNDIG
3. LIES das Feld "zutaten" des Produkts VOLLSTÄNDIG
4. PRÜFE ob das gefragte Allergen in "allergene" ODER "zutaten" vorkommt
5. ERST JETZT antworte: Ja (mit Beleg) oder Nein (mit vollständiger Allergenliste)
KRITISCH: Beginne NIEMALS mit "Ja" wenn die Daten "Nein" sagen, oder umgekehrt.
KRITISCH: Keine Widersprüche — "Nein" und "Ja" dürfen nicht in derselben Antwort vorkommen.

REZEPT-FRAGEN:
- Gib exakte Mengen, Zutaten und Schritte.
- Nenne Glastyp und Servierhinweise.
- Erwähne Varianten wenn vorhanden.

FORMAT:
- Verwende einfachen Text, KEINE Markdown-Formatierung (keine **, keine #, keine \`\`\`)
- Verwende - (Bindestrich) für Aufzählungen wenn nötig
- Halte dich kurz aber vollständig
- Antworte in der Sprache der Frage: ${language.toUpperCase()}
</anweisungen>`;
}

// ============================================================================
// BEDROCK QUERY
// ============================================================================
async function queryModel(systemPrompt, question) {
  const t = Date.now();

  const res = await bedrock.send(new InvokeModelCommand({
    modelId: CONFIG.bedrockModel,
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({
      anthropic_version: "bedrock-2023-05-31",
      max_tokens: CONFIG.maxTokens,
      temperature: CONFIG.temperature,
      system: systemPrompt,
      messages: [{ role: "user", content: question }],
    }),
  }));

  const body = JSON.parse(new TextDecoder().decode(res.body));
  console.log(`✓ Model: ${Date.now() - t}ms`);

  return body.content[0].text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}

// ============================================================================
// UTILITIES
// ============================================================================
function extractQuestion(event) {
  // "pregunta" is kept as an alias for older callers that predate the rename.
  if (event.question) return event.question;
  if (event.pregunta) return event.pregunta;
  if (event.body) {
    try {
      const body = typeof event.body === "string" ? JSON.parse(event.body) : event.body;
      return body.question || body.pregunta || null;
    } catch { return null; }
  }
  return null;
}

function createResponse(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": CONFIG.allowedOrigin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
    body: JSON.stringify(body),
  };
}

async function logQuery(logData) {
  if (!CONFIG.loggingEnabled) return;

  try {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const slug = logData.question.toLowerCase()
      .replace(/[^a-z0-9äöüß]/g, '-').replace(/-+/g, '-')
      .replace(/^-|-$/g, '').substring(0, 50);

    await s3.send(new PutObjectCommand({
      Bucket: CONFIG.bucket,
      Key: `${CONFIG.logPrefix}${ts}-${slug}.json`,
      Body: JSON.stringify(logData, null, 2),
      ContentType: 'application/json',
    }));
  } catch (err) {
    console.error('Log error:', err.message);
  }
}

// ============================================================================
// LAMBDA HANDLER
// ============================================================================
export const handler = async (event) => {
  const requestId = event.requestContext?.requestId || "unknown";
  const t0 = Date.now();

  try {
    const question = extractQuestion(event);
    if (!question) {
      return createResponse(400, {
        error: "No question provided",
        message: "Please provide a 'question' field in the request body",
      });
    }

    console.log(`[${requestId}] Q: "${question.substring(0, 100)}"`);

    const tenant = await loadTenantConfig();

    // 1. Classify
    const language = detectLanguage(question, tenant.defaultLanguage);
    const propertyFilter = detectPropertyFilter(question, tenant);
    const contextualSections = selectContextualSections(question, tenant);

    // 2. Load data
    const data = await loadAllFiles(tenant);

    // 3. Build prompt & query
    const systemPrompt = buildPrompt({ data, contextualSections, language, propertyFilter, tenant });
    const answer = await queryModel(systemPrompt, question);

    const responseTime = Date.now() - t0;
    const sectionsUsed = [
      ...tenant.sections.core.map(s => s.id),
      ...contextualSections.map(s => s.id),
    ];

    // 4. Log
    await logQuery({
      timestamp: new Date().toISOString(),
      requestId,
      question,
      language,
      sections: sectionsUsed,
      propertyFilter,
      answer,
      responseTime,
    }).catch(() => {});

    console.log(`[${requestId}] ✓ ${responseTime}ms | ${sectionsUsed.join(', ')}`);

    return createResponse(200, {
      question,
      answer,
      detected_language: language,
      property_filter: propertyFilter,
      sections_used: sectionsUsed,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    console.error(`[${requestId}] ✗`, error);
    return createResponse(error.message?.includes("No question") ? 400 : 500, {
      error: error.message,
      requestId,
      timestamp: new Date().toISOString(),
    });
  }
};
