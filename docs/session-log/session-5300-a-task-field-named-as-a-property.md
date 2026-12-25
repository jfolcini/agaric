# Session 5300 — a task field named as a property

Found while building the sorts of #7856. The advanced query groups by a property and folds one, and `todo_state`, `priority`, `due_date` and `scheduled_date` are properties to whoever writes the request: the MCP tool's `groupBy` takes `{ type: "Property", key: "todo_state" }`. Their values are in columns of `blocks`, and `block_properties` rejects their keys, so every block came back under "none", and a sum over `priority` was empty. A filter on the same key already reads the column.

The app itself names these fields by their own group keys (`State`, `Priority`), so nobody saw it in the interface.

Shown red, `cargo nextest run -p agaric-store -E 'test(a_task_field_named)'`: `todo_state: {"none": 6}`, where one block is `DOING` and two are `TODO`.
