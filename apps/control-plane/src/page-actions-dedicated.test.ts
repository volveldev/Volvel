// The page action suite again, with the tables in a database of their own.
process.env.VX_DATA_MODE = "dedicated";
await import("./page-actions.test.js");
