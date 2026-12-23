---
"@volvel/sdk": minor
---

### For tenant developers

- **A script or a flow that changes a row does not round the long numbers in its JSON.** This applies to a number with more digits than a script can hold, such as an ID of 19 digits. Before, a script that read the row, changed another key and wrote the JSON back stored a rounded number. Volvel now keeps the stored number where the new JSON has what it rounds to. This also applies to a row in a data source, and to a program that uses the API.
- **The run's log says when a long number was kept, and when a number can be rounded.** Volvel cannot always tell which number is meant: for example, when two customers in the JSON have IDs that round to the same number, and one of the customers changed. The line has the column and the path. To keep each digit, write the number as text.
- **The answer of the API names the long numbers that it kept.** When a program changes a row, the answer has the header `volvel-kept`, with the path and the exact number. To store the rounded number itself, make the column empty first and then write it.
- **An app can read the header `volvel-rounded`.** Before, the browser did not show this header to an app.
