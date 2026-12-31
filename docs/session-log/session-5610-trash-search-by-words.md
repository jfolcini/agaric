# Session 5610 — The Trash search finds words in any order

Follows #8172 (#8054, V6-02). Its Trash search took what was typed as one phrase. #8194 opens the Trash with the words that Search did not find, and Search matches words in any order, so *Look in the Trash* would have found nothing for "pod heliotrope" where the Trash holds "heliotrope pod".

- A block matches when its text holds every word; the row shows the first line that holds them all, or else the first that holds one.
- The backend's test, the fixture `trash_search_words` and the browser test for a page found by a line in it hold two words out of order.
