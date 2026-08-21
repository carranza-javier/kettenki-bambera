// ========================================
// BAMBERA — canned answers for mock mode (optional)
//
// Copy to mock-responses.js and fill in with content for the client you are
// demoing. Load it before mock.js in index.html when you use it.
//
// Matching is a plain substring check against the lowercased question, first
// match wins, so put the more specific entries first. "default" is returned
// when nothing matches.
// ========================================

window.BAMBERA_MOCK_RESPONSES = {
    'morning-shift': {
        keywords: ['frühschicht', 'morning shift', 'opening'],
        answer: `Während der Frühschicht musst du folgende Aufgaben erledigen:

Öffnung (7:00 Uhr):
1. Licht einschalten und Heizung prüfen
2. Kaffeemaschinen einschalten und vorheizen
3. Kasse vorbereiten und Startbestand zählen`
    },

    default: {
        keywords: [],
        answer: `Dazu finde ich nichts im Handbuch.

Frage mich zum Beispiel nach:
- Aufgaben pro Schicht
- Rezepten
- Zutaten und Allergenen`
    }
};
