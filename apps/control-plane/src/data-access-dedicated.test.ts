// The data access suite again, its tests of files with it, with the tables in a database of their own.
process.env.VX_DATA_MODE = "dedicated";
await import("./data-access.test.js");
