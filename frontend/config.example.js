// ============================================================================
// BAMBERA — per-client frontend configuration
//
// Copy this file to config.js and fill it in for the client you are deploying.
// config.js is gitignored on purpose: it holds the client's API endpoint and
// their public-facing naming, which does not belong in the product repo.
//
// Nothing secret goes in here. This file ships to the browser, so treat every
// value as public. Credentials live in AWS; the browser only ever holds the
// short-lived token the login endpoint hands back.
// ============================================================================

window.BAMBERA_CONFIG = {
  // Short identifier for this client. Used to namespace the browser storage
  // keys, so two Bambera deployments on the same domain do not collide.
  clientId: 'example',

  // Base path this deployment is served from. Used for the idle redirect.
  basePath: '/assistant/',

  api: {
    // API Gateway stage URL, no trailing slash.
    baseUrl: 'https://REPLACE-ME.execute-api.eu-central-1.amazonaws.com',
    askPath: '/ask',
    loginPath: '/login',
    timeoutMs: 30000,
  },

  branding: {
    // Product name in the header. Leave as Bambera unless white-labelling.
    productName: 'Bambera',
    // Client name shown next to the logo once a conversation has started.
    // Set to null to hide it.
    clientName: 'Example Cafe',
    poweredBy: { label: 'KettenKI', url: 'https://kettenki.com' },
  },

  // Interface languages offered by the switcher. The first one is the default.
  languages: ['de', 'en'],

  // Tagline under the logo and the three starter questions, per language.
  // Keep the keys in sync with `languages`.
  content: {
    de: {
      subtitle: 'Deine intelligente Assistentin',
      suggestions: [
        { label: 'Frühschicht Aufgaben', question: 'Welche Aufgaben muss ich während der Frühschicht erledigen?' },
        { label: 'Beispielrezept', question: 'Wie bereite ich das Getränk des Hauses zu?' },
        { label: 'Zutaten', question: 'Welche Zutaten enthält der Kuchen?' },
      ],
    },
    en: {
      subtitle: 'Your intelligent assistant',
      suggestions: [
        { label: 'Morning shift tasks', question: 'What tasks do I need to complete during the morning shift?' },
        { label: 'Example recipe', question: 'How do I prepare the house drink?' },
        { label: 'Ingredients', question: 'What ingredients are in the cake?' },
      ],
    },
  },

  // Log the user out after this long without interaction. 0 disables it.
  inactivityTimeoutMs: 10 * 60 * 1000,

  // Serve canned answers from mock-responses.js instead of calling the API.
  mockEnabled: false,
};
