---
title: Check who sees a model's rows
description: Say who sees the rows of a model's table as a sentence, then check it as a person or a group and read how many rows they would see.
subjects: [pipelines, models, access, rows]
since: "0.12"
---

## Check who sees a model's rows

By the end you will have given a model's table a row rule, "A reader sees a row when its clinic is one of their groups.", and checked it as a front-desk person, who sees only their own clinic's rows. The example is a model that gives a `clinic` column, such as Fernhill's `revenue/daily_by_clinic`.

## Before you start

- A model that has run, so that its table holds rows. Check as reads the table as it is deployed, and a model that has never run says "Run it once to check who sees which rows." Fernhill's `revenue/daily_by_clinic` has run, and its **Access** tab is read only: reading it and checking as a person need no change.
- To write the rule, a dev workspace and `resource:write`, and to deploy it `deployment:write`. To check as a person, `data_all:read`. A workspace admin has them. See the [permissions reference](../../../administer/reference/permissions).
- A model reads every row of what it reads, so its table does not take the rules of its inputs. The tab says so: "`invoices` has its own rules, but this table keeps every row it builds. These rules are what protect them here."

## Choose who sees the rows

:::steps
1. Open the model in its editor and press the **Access** tab. **Who sees rows** has three cards:
   - **Anyone who can read data**: "Every row, to everyone with data:read."
   - **Rules decide**: "A reader sees the rows a rule lets them."
   - **Only the all-rows permission**: "Nobody else sees any row."
2. Press **Rules decide**. It says "No rule yet: nobody but the all-rows permission sees a row."
3. Press **or start from**, and choose the suggestion "clinic is one of their groups". The suggestions are built from the table's columns. Or press **+ Rule** to start from a blank one.
:::

::screenshot{name=console/model-access alt="The Access tab of revenue/daily_by_clinic: the rule as a sentence, and Check as under it."}

## Read the rule as a sentence

A rule is one sentence with blanks: "A reader sees a row when its [clinic] [is] [one of] [their groups]". Press a blank to change it:

- The first blank is a column of the table. A column no rule can test is grayed, with why: "day — a date: a rule tests text, IDs, whole numbers or choices".
- The next ones say how it compares: **one of** or **equal to**, and what it compares with: **their groups**, an attribute of the reader such as their email, or them.
- A rule's **⋯** duplicates or removes it.

The rail's **Who sees its rows** now says it in one sentence: "A reader sees a row when its clinic is one of their groups." A draft that changes it says what is deployed: "Changed in the draft. Deployed: Everyone who can read data sees every row."

## Check it as a person

:::steps
1. Under **Check as**, press the box. It lists people and groups: "Jess Morgan · Front desk, northside", "Omar Haddad · Front desk, riverside", "Lena Fischer · Front desk, hilltop", and the groups. Type to narrow it.
2. Choose Jess Morgan. A moment later it says what she would see by the rules on screen: "sees 1 of 3 clinics, 49 of 139 rows."
3. Change the rule, and the answer follows. It checks the rules as they are on screen, deployed or not.
:::

## Deploy it

Press **Deploy draft**, then **Deploy**. The dialog says "It changes who sees its rows."

## The result

The table's rows are visible by the rule. The rail says it in one sentence, and **Check as** says what a person sees, as "sees N of M rows".

## In the console and in the repository

The tab writes `rules` in the model's file. Its foot says "Writes rules". **Anyone who can read data** is `type: open`, **Rules decide** is `type: rules` with a list, and **Only the all-rows permission** is `rules: { type: rules, rules: [] }`. In the repository you write the same key in `<path>.model.yaml`. This is Fernhill's `revenue/daily_by_clinic`:

```yaml title=platform/revenue/daily_by_clinic.model.yaml
  rules:
    type: rules
    rules:
      - allow: read
        when:
          column: clinic
          in: groups
```

See [Models in detail](../../../develop/reference/pipelines/models-in-detail) for the keys, and [The model editor](../../reference/screens/build/model-editor) for every control of the tab.

## If it does not work

- **Check as says "Run it once to check who sees which rows."** The model has not run, or it was never deployed ("Deploy it, and run it once, to check who sees which rows."). Run it.
- **Check as says "Fix the rule above to check it."** A rule is not complete. Fill every blank.
- **Check as is missing.** It takes `data_all:read`.
- **A column is grayed.** A rule tests text, IDs, whole numbers or choices. A date or a decimal number cannot be compared with a group. The sentence says why.
- **A warning names an input's rules.** An input's rules decide who sees its rows, and this table keeps every row it builds. When it names columns this table has, the warning offers **Start from invoices' rules**, for an input called `invoices`.
- **The tab is read only.** The repository owns the model, the workspace is a production workspace, or you lack `resource:write`.
