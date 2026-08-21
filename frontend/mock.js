// ========================================
// BAMBERA — mock mode
//
// Serves canned answers instead of calling the API, for demos and for
// front-end work without an AWS deployment. Switched on with
// `mockEnabled: true` in config.js.
//
// The answers themselves are client content, so they live in an optional
// mock-responses.js (gitignored, see mock-responses.example.js). Without
// that file, mock mode falls back to a single placeholder answer.
// ========================================

const MOCK_CONFIG = {
    delay: 2000,        // Simulated network delay in milliseconds
    randomErrors: false, // Enable random error simulation
    errorRate: 0.1       // 10% chance to simulate a network error
};

const MOCK_FALLBACK = {
    default: {
        keywords: [],
        answer: 'Mock mode is on, but no mock-responses.js was loaded. '
            + 'Copy mock-responses.example.js to mock-responses.js to add canned answers.'
    }
};

function mockResponses() {
    return window.BAMBERA_MOCK_RESPONSES ?? MOCK_FALLBACK;
}

/**
 * Searches for a mock response based on the question
 * @param {string} question - User question
 * @returns {string} - Mock answer
 */
function findMockResponse(question) {
    const questionLower = question.toLowerCase();
    const responses = mockResponses();

    for (const [category, data] of Object.entries(responses)) {
        if (category === 'default') continue;

        const matchFound = (data.keywords ?? []).some(keyword =>
            questionLower.includes(keyword.toLowerCase())
        );

        if (matchFound) {
            return data.answer;
        }
    }

    return responses.default?.answer ?? MOCK_FALLBACK.default.answer;
}

/**
 * Simulates a call to the assistant API
 * @param {string} question - User question
 * @returns {Promise<Object>} - Mock API response
 */
async function mockAsk(question) {
    // Simulate network delay
    await new Promise(resolve => setTimeout(resolve, MOCK_CONFIG.delay));

    // Simulate random errors
    if (MOCK_CONFIG.randomErrors && Math.random() < MOCK_CONFIG.errorRate) {
        throw new Error('NETWORK');
    }

    return {
        question: question,
        answer: findMockResponse(question),
        timestamp: new Date().toISOString(),
        mock: true
    };
}

// Export for use in other modules (script.js)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { MOCK_CONFIG, mockAsk };
}
