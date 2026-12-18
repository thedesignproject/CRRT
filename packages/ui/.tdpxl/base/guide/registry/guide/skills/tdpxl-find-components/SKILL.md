---
name: tdpxl-find-components
description: Search the full TDPXL registry before building any UI piece that is not already installed — a component, hook, chart, form, section or page. Finds an exact match, items to combine, or a block that already composes them, so nothing is hand-written that TDPXL already has. Use before creating any new component file or complex UI.
---

# Find TDPXL items before building

Only some TDPXL items are installed in this project. The registry has many more
components, hooks, charts and blocks, and several of them may combine into what
you need. Research first, then build.

## 1. Break the need into parts

Write the UI as a short list of parts, by purpose. Example, "a filterable
member list with invite": search input, filter dropdown, table, row actions
menu, avatar, invite dialog with a form, toast on success.

## 2. Search the whole registry

```bash
npx @thedesignproject/tdpxl list --json
```

It returns every item (`name`, `type`, `title`, `description`) from the
registry in `tdpxl.json`. For each part, find candidates by purpose, not only
by name: a toast is `sonner`, a modal is `dialog`, a dropdown may be `select`,
`combobox` or `dropdown-menu`, a date field is `date-picker`, an empty state is
`empty`.

Look at blocks (`--type block`) too: a block that already combines most of
your parts (a dashboard, a settings form, a login page) is the best starting
point.

If the TDPXL MCP server is connected, `list_items`, `get_item`,
`get_examples` and `search_docs` give the same data.

## 3. Read the candidates

The site is the registry URL in `tdpxl.json` without the trailing `/r`.

- `<registry>/<name>.json`: `registryDependencies` shows what an item is built
  from (for example `combobox` = `command` + `popover`), and the
  `.meta.json` file inside it says when to use it, when not to, and
  alternatives.
- `<site>/docs/components/<name>.md`: API and focused examples.

Drop candidates whose `whenNotToUse` matches your case, and follow the
`alternatives` they name.

## 4. Decide, and tell the user in a few lines

For each part, one of:

- **Use**: an item fits as is.
- **Combine**: no single item fits, but installed or registry items compose it.
  Follow how an existing block composes them.
- **Build**: nothing fits. Build it from TDPXL items and semantic roles, and say
  in one line why nothing in the registry fit. Give the new component a
  `<name>.meta.json` next to it in the same v2 shape as the installed ones
  (alternatives name installed or project components; rule ids come from
  `tdpxl/rules.json`), and make it pass `npx @thedesignproject/tdpxl check meta`.

Then install everything at once:

```bash
npx @thedesignproject/tdpxl add <name> <name> ...
```

Read each new item's `.meta.json` before composing, and run
`npx @thedesignproject/tdpxl check` when done.
