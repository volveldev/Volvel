---
"@volvel/sdk": minor
---

### For operators

- **A branch step's cases read as sentences.** Opening a branch in the flow editor shows each case as
  "When quote · needs_approval is true", with "And / or" for more conditions. Each condition is a
  value you pick from what the flow offers, an operator that fits its type (a number is over, under,
  at least, at most or between; a yes/no is true or false; a text starts with, ends with or is one
  of; a value that may be missing is set or not set), and a value that follows the type: a number
  box, or a select for a field that lists its values. A case is still one expression, so flows
  written in YAML or code open as before. One a sentence cannot say, such as `a && (b || c)`, stays
  an expression and is not rewritten. "Write as an expression" opens the expression editor for any
  case.
- **A test run says which way a branch went.** Under each case, the panel says what it gave in the
  test run ("With the test run: true, so it went this way") and marks the case the run took. With
  no run, nothing is said.
- **A new case starts empty** and is listed in the flow's problems until it has a condition, where
  it used to start as `true`.
