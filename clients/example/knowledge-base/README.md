# Knowledge base format

The knowledge base is a set of JSON files in the client's S3 bucket. Bambera
sends them to the model verbatim, wrapped in named `<sektion>` tags, so the
structure below is a convention rather than a schema the code enforces — with
one exception, noted at the end.

Real client knowledge bases are **not** kept in this repo. They are the
client's operational data and usually contain staff names, phone numbers and
supplier details. They live in the client's bucket and nowhere else.

## Which files exist

Whatever `assistant.json` declares. `sections.core` is sent on every request;
`sections.contextual` is added only when the question matches its keywords.
Adding, renaming or removing a file is a change to `assistant.json`, never to
the code.

## Shape of a section

A section is one JSON object. The convention used so far:

```json
{
  "sektion": "Service",
  "beschreibung": "Was diese Sektion abdeckt",
  "wichtige_hinweise": ["Kurze Merksätze, die oben stehen sollen"],
  "alle_themen": ["Stichwort", "Stichwort"],
  "kategorien": [
    {
      "kategorie_name": "Reservationen",
      "themen": [
        {
          "name": "Reservation annehmen",
          "tags": ["Reservation", "Telefon"],
          "regeln": ["Eine Regel pro Eintrag, kurz und wörtlich"],
          "schritte": ["Schritt 1", "Schritt 2"],
          "notizen": "Freitext oder null"
        }
      ]
    }
  ]
}
```

Keep entries short and literal. The model is instructed to quote the data
rather than summarise it, so a rule written as one clear sentence comes back
as one clear sentence.

## The one part the code depends on

The section named by `propertyFilter.sourceSection` (`sortiment.json` in the
example) is the only file the code reads into rather than passing through. It
must be shaped like this:

```json
{
  "kategorien": [
    {
      "kategorie_name": "Kuchen",
      "produkte": [
        {
          "name": "Schokoladenkuchen",
          "zutaten": ["Mehl", "Zucker", "Eier", "Butter", "Schokolade"],
          "allergene": ["Gluten", "Eier", "Milch"],
          "vegan": false,
          "vegetarisch": true,
          "glutenfrei": false,
          "laktosefrei": false
        }
      ]
    }
  ]
}
```

The key names `kategorien` / `produkte` / `name` are configurable per client
via `propertyFilter.groupsKey` / `itemsKey` / `nameKey`.

Every boolean property listed in `propertyFilter.properties` must be present
on every product, as a real boolean. When a question asks for one of them,
Bambera filters the section down to the products where that field is `true`
and hands the model the resulting allow-list. A missing field is treated as
not true, so the product silently disappears from those answers — which is the
safe direction, but it means an incomplete file quietly narrows results.

The prompt tells the model that these booleans are the only truth and that it
must never infer the property from the ingredient list. That is deliberate:
"contains no milk in the ingredients" is not the same claim as "is safe for a
lactose-intolerant guest", and only the client can make the second one.
