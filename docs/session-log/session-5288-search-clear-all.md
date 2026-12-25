# Session 5288 — *Clear all* clears a search whose `OR` joins filters

Found while building #7858. In the Search view, *Clear all* on `tag:#work OR tag:#home` did nothing: the handler emptied the filters and kept the tree over them, so writing the query back threw. It now keeps the words and nothing else.

`SearchPanel.test.tsx` *Clear all drops the filters an OR joins and keeps the words* was red with `Cannot read properties of undefined (reading 'kind')`.
