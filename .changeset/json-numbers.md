---
"@volvel/sdk": minor
---

### For tenant developers

- **Breaking: the API refuses a long number in a `json` column that it would change.** This applies to a number that a double does not hold, such as an ID of 19 digits. Before, the API stored `1234567890123456789` as `1234567890123456800` and said nothing. The answer is now 400, with the path of the number, and nothing is stored. If your program sends such numbers, send them as text: `"1234567890123456789"`. If your program reads that JSON, make it accept text there. This applies when you add or change rows, also in a data source, and when you run an action of a page. Scripts and flows still round such a number when they write JSON back.
- **An answer says which numbers in JSON it rounded.** A list of rows and the result of a query have `roundedNumbers`, and the answer for one row has the header `volvel-rounded`. Both give the path of the number and the exact number as text. The rows in the answer are the same as before.
- **A form does not change a long number in JSON when you save.** The console and the forms of an app show the number as the table has it. Before, a change of another key in the same JSON stored the rounded number. The form now says which number has too many digits. You can put it in quotes, or save the other fields.
- **A CSV file has the long numbers in JSON as the table has them.** This applies to the export of a table and to the download of a widget. Before, they were rounded.
- **A table's file is refused when the default of a `json` column has such a number.** The message names the column and the number. Put the number in quotes.
- **A cell in a table's rows shows the whole reason that it was not saved.** Before, a long reason was cut at the edge of the column.
- **An action of a page copies long numbers in JSON as the record has them.** This applies to an action that sets a `json` column from another one. Before, the copy had the rounded number.
- **Numbers that an earlier save rounded stay wrong.** Volvel does not have the digits that were lost. If your tables have JSON with IDs of more than 15 digits, compare them with the system that they came from, and correct them from there. Write them as text.
