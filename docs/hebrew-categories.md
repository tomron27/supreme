# Hebrew shopping categories

The app ships an original list of generic shopping terms and spelling variants. It does not import catalog records, brand or SKU lists, images, prices, or the user's shopping data. The department IDs and their order are unchanged.

Matching checks the exact normalized personal choice first, including an explicit Uncategorized choice. It then checks exact built-in names and aliases, including the name after removing a recognized package count or size. A limited set of package words and product variants can also match at this step.

If those checks do not match, the app looks for known keywords at whole-word or whole-phrase boundaries. The longest matching phrase wins; equally long matches favor the one appearing first in the item name. For example, baby, adult and dog diapers default to Personal care, vegan cheese defaults to Dairy, and infant formula defaults to Baby. Plain "wipes" stays Uncategorized. Existing exact assignments for soy and almond drinks remain in Drinks.

After keywords, a small set of phrase patterns handles qualified terms such as body wash and shopping shorthand for scrub pads. The last fallback is a typo match: one letter edit or adjacent swap can count when the Hebrew phrase is long enough, the start of each word stays the same, and one department is clearly ahead. Weak or tied typo matches stay Uncategorized. The item name, not its note, drives matching. The category panel distinguishes flexible matches from exact built-in matches.

Additions should use generic phrases someone might put on a list, not a retailer's product title. Test an adjacent term that means something else, and confirm a previously valid personal choice still wins. See `tests-db/category-holdout.json` for independent examples; its scores are about those examples, not overall Hebrew shopping accuracy.

Reference material used during research, not imported:

- [Wikidata Hebrew lexeme guidance](https://www.wikidata.org/wiki/Wikidata:Lexicographical_data/Documentation/Languages/he) and [licensing](https://www.wikidata.org/wiki/Wikidata:Licensing): spelling and variant forms. No lexeme dataset was loaded into the app.
- [Academy of the Hebrew Language spelling guidance](https://hebrew-academy.org.il/topic/hahlatot/missingvocalizationspelling/): useful context for reviewing pointed and unpointed forms. No terminology list was imported.
- [GS1 Global Product Classification](https://www.gs1.org/standards/gpc/get-started): a guide to checking coverage and differences like fresh vs. frozen, not a source for the app's aisle names or entries.
- [Open Food Facts data and terms](https://world.openfoodfacts.org/data) and Israeli retail reference pages were considered and not imported. The app does not depend on their reuse terms, APIs, or availability.
