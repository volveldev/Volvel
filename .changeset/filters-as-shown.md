---
"@volvel/sdk": patch
---

### For operators

- **A number filter of a page takes the amount that the table shows.** For a column kept in cents, type 100 to find $100.00. Before, 100 meant 100 cents, which is $1.00. The filter now shows the sign of the currency. Links that you saved, and the value that a filter starts with, keep their meaning.
- **A percentage is typed as you see it.** Type 25 for 25%, in a filter by column and in a number filter of a page. Before, you typed 0.25. Links that you saved keep their meaning.
- **"Starts as" of a number filter is typed in the same way.** In the builder, type 100 for $100.00. The page's file still holds the number that the column keeps, such as 10000.
- **A form does not blame another person when the record did not take what you saved.** This happens when a button gives a field only to a flow. If you type on after the save, the form now says "Notes does not hold what you saved. What you typed is kept."
- **An amount in a currency without cents is typed as it is written.** Yen are shown as 1500 in a form, not as 1500.00. When a column holds a part of a yen, the form shows it too, such as 1500.55. An amount in dinars can have three decimals, such as 1.234, when the column keeps whole dinars. Before, a form refused it.
- **A form takes a part of a unit for money kept in whole units.** Type 12.50 for a column of numbers that keeps dollars. Before, the form said "Enter a whole number."
- **An amount that can mean two things is refused with both of them.** For 10.000, the form says "This can mean 10,000 or 10." and how to write each.

### For tenant developers

- **A new route says how a page's number filters are typed.** `GET /tenants/{t}/workspaces/{w}/filter-formats` gives the format of each number filter, such as money kept in cents. The value that you send in `filters` does not change: it is the number that the column keeps.
