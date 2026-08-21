// ============================================================================
// CONFIGURATION
//
// Nothing in this file is client specific. Infrastructure comes from the
// Lambda environment variables; everything about a given client (identity,
// knowledge base layout, routing keywords) comes from the tenant config
// object stored next to that client's knowledge base in S3.
//
// Deploying Bambera for a new client means: a new bucket, a new set of env
// vars and a new assistant.json. No code changes.
// ============================================================================

import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. See .env.example.`
    );
  }
  return value;
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

function number(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) {
    throw new Error(`Environment variable ${name} must be a number, got "${raw}".`);
  }
  return parsed;
}

function boolean(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "true" || raw === "1";
}

export const CONFIG = {
  // --- Infrastructure ---
  // AWS_REGION is injected by the Lambda runtime itself; BAMBERA_REGION
  // overrides it when the bucket and the Bedrock endpoint live elsewhere.
  region: optional("BAMBERA_REGION", process.env.AWS_REGION || "eu-central-1"),
  bucket: required("BAMBERA_KB_BUCKET"),
  assistantConfigKey: optional("BAMBERA_ASSISTANT_CONFIG_KEY", "assistant.json"),
  knowledgeBasePrefix: optional("BAMBERA_KB_PREFIX", ""),

  // --- Model ---
  bedrockModel: required("BAMBERA_BEDROCK_MODEL_ID"),
  maxTokens: number("BAMBERA_MAX_TOKENS", 1500),
  temperature: number("BAMBERA_TEMPERATURE", 0.0),

  // --- Runtime behaviour ---
  cacheExpirationMs: number("BAMBERA_CACHE_TTL_MS", 5 * 60 * 1000),
  allowedOrigin: optional("BAMBERA_ALLOWED_ORIGIN", "*"),

  // --- Query logging ---
  // Logs contain the raw staff question and the answer. Whether that is
  // acceptable is a per-client decision, so it is off unless switched on.
  loggingEnabled: boolean("BAMBERA_LOG_QUERIES", false),
  logPrefix: optional("BAMBERA_LOG_PREFIX", "logs/"),
};

export const s3 = new S3Client({ region: CONFIG.region });

async function fetchJsonAt(key) {
  const res = await s3.send(
    new GetObjectCommand({ Bucket: CONFIG.bucket, Key: key })
  );
  return JSON.parse(await res.Body.transformToString());
}

// Knowledge base files are read relative to BAMBERA_KB_PREFIX; the tenant
// config key is absolute, so it can sit at the bucket root.
export async function fetchJson(name) {
  return fetchJsonAt(`${CONFIG.knowledgeBasePrefix}${name}`);
}

// ----------------------------------------------------------------------------
// Tenant configuration
//
// Shape is documented in clients/example/assistant.json. Validated on load so
// a malformed client config fails loudly at deploy time instead of producing
// a confusing prompt at request time.
// ----------------------------------------------------------------------------
function validateTenant(tenant) {
  const problems = [];

  if (!tenant.identity?.name) {
    problems.push("identity.name is required");
  }

  const core = tenant.sections?.core;
  if (!Array.isArray(core) || core.length === 0) {
    problems.push("sections.core must be a non-empty array");
  }

  const contextual = tenant.sections?.contextual ?? [];
  if (!Array.isArray(contextual)) {
    problems.push("sections.contextual must be an array when present");
  }

  const seen = new Set();
  for (const section of [...(core ?? []), ...(Array.isArray(contextual) ? contextual : [])]) {
    if (!section?.id || !section?.file) {
      problems.push(`every section needs an id and a file (got ${JSON.stringify(section)})`);
      continue;
    }
    if (seen.has(section.id)) problems.push(`duplicate section id "${section.id}"`);
    seen.add(section.id);
  }

  for (const section of Array.isArray(contextual) ? contextual : []) {
    if (!Array.isArray(section?.keywords) || section.keywords.length === 0) {
      problems.push(`contextual section "${section?.id}" needs a non-empty keywords array`);
    }
  }

  const filter = tenant.propertyFilter;
  if (filter?.enabled) {
    if (!filter.sourceSection) {
      problems.push("propertyFilter.sourceSection is required when the filter is enabled");
    } else if (!seen.has(filter.sourceSection)) {
      problems.push(
        `propertyFilter.sourceSection "${filter.sourceSection}" is not one of the declared sections`
      );
    }
    if (!filter.properties || Object.keys(filter.properties).length === 0) {
      problems.push("propertyFilter.properties must list at least one property");
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `Invalid ${CONFIG.assistantConfigKey} in s3://${CONFIG.bucket}: ${problems.join("; ")}`
    );
  }
}

const TENANT_DEFAULTS = {
  defaultLanguage: "de",
  propertyFilter: { enabled: false, properties: {} },
};

let tenantCache = { value: null, timestamp: 0 };

export async function loadTenantConfig() {
  const fresh =
    tenantCache.value && Date.now() - tenantCache.timestamp < CONFIG.cacheExpirationMs;
  if (fresh) return tenantCache.value;

  const raw = await fetchJsonAt(CONFIG.assistantConfigKey);
  validateTenant(raw);

  const tenant = {
    ...TENANT_DEFAULTS,
    ...raw,
    sections: {
      core: raw.sections.core,
      contextual: raw.sections.contextual ?? [],
    },
    propertyFilter: { ...TENANT_DEFAULTS.propertyFilter, ...(raw.propertyFilter ?? {}) },
  };

  tenantCache = { value: tenant, timestamp: Date.now() };
  return tenant;
}
