# Hebrew shopping categories

The app ships an original list of generic shopping terms and spelling variants. It does not import catalog records, brand or SKU lists, images, prices, or the user's shopping data. The department IDs and their order are unchanged.

Matching uses the exact normalized personal override first, even when the override explicitly means Uncategorized. It then checks exact base aliases and tightly bounded package-count, package-size, and named product variants. It does not search for arbitrary keywords inside a phrase. For example, baby and adult diapers default to Personal care, dog diapers to Pets, and infant formula to Baby; plain "wipes" stays Uncategorized because the intended aisle is unclear. Existing live assignments for soy and almond drinks remain in Drinks rather than moving them based on the new seed.

The typo fallback uses the best alias in each department, never a sum of aliases. It can accept one letter edit or adjacent swap when the normalized Hebrew phrase is long enough, the start of each word stays the same, and the winning department leads the nearest competitor by enough. Ties and weak matches stay uncategorized. Diaper phrases recognize generic names and spelling variants plus explicit child, adult or pet recipients. Body-wash terms recognize a limited audience and skin-care vocabulary. Common shopping shorthand for scrub pads is grouped with Cleaning, but explicit sewing or footwear phrases do not inherit that category. Unrecognized suffixes are not dropped across the dictionary. The item name, not its optional note, drives automatic matching. The category panel distinguishes a flexible match from an exact built-in one.

Additions should use generic phrases someone might put on a list, not a retailer's product title. Test an adjacent term that means something else, and confirm a previously valid personal choice still wins. See `tests-db/category-holdout.json` for independent examples; its scores are about those examples, not overall Hebrew shopping accuracy.

Reference material used during research, not imported:

- [Wikidata Hebrew lexeme guidance](https://www.wikidata.org/wiki/Wikidata:Lexicographical_data/Documentation/Languages/he) and [licensing](https://www.wikidata.org/wiki/Wikidata:Licensing): spelling and variant forms. No lexeme dataset was loaded into the app.
- [Academy of the Hebrew Language spelling guidance](https://hebrew-academy.org.il/topic/hahlatot/missingvocalizationspelling/): useful context for reviewing pointed and unpointed forms. No terminology list was imported.
- [GS1 Global Product Classification](https://www.gs1.org/standards/gpc/get-started): a guide to checking coverage and differences like fresh vs. frozen, not a source for the app's aisle names or entries.
- [Open Food Facts data and terms](https://world.openfoodfacts.org/data) and Israeli retail reference pages were considered and not imported. The app does not depend on their reuse terms, APIs, or availability.
