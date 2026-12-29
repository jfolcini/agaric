# Structure with tags and properties

At the end you have a reading list that is a table: one row for each book, with its author and whether you finished it. You also have a list that keeps itself up to date inside another page.

You can start with none of this. Tags and properties go on notes you already have, so wait until you miss them.

## Which one, when

- **A page** is for a thing you write about: a book, a trip, a person.
- **A tag** is for a kind of thing: `#book`, `#garden`, `#waiting`. Use one when you want to see all of them together.
- **A property** is for a fact that each of them has: the author, the price, the date. Use one when you want to sort or compare.

If you are in doubt, write a plain line. You can always add the rest.

## Set it up

1. Make a page called "The Overstory" with *New page*.
2. Open *Page actions* (⋮) at the top of the page and choose *Add tag*. Type `book` and press `Enter`.
3. Open *Tags* in the sidebar and click *book*. On a phone, go to *Journal* first: *Tags* is in the menu behind the button at the top left.
4. Open *Fields and bulk edit*, press *Add property*, type `author` and choose *Create "author"*. Leave *Value type* on *text* and press *Create definition*.
5. Do the same with `finished`, and pick *date* as its type.

The tag's page is now a table. *The Overstory* is its first row, with a column for each property. Click a cell to fill it in.

To add a book, type its title in the last row, *New*, and press `Enter`. That makes a page with the tag on it.

## A week with it

**Monday.** A friend names two books. You type both into the table and leave the other cells empty.

**Tuesday.** In the journal you write "Lend Maya the pruning book #book" and a space. The word turns into a tag. The line is listed under the table, in *Also tagged*: it speaks of a book, but it is not one, so it takes no row.

**Thursday.** You want the books on your page *Reading list* too. On an empty line there, type `/query` and press `Enter`. In *Build query*, under *Simple*, with *Tag* chosen, pick `book`, turn on *Show results as table*, and press *Insert query*. The list stays in the page, and a new book appears in it by itself. So does the line about Maya, because it has the tag too.

**Saturday.** You finish *The Overstory*. You click its *finished* cell, pick the date, then click the heading to sort by it.

A list you look at often, but that belongs to no page, can be a saved view:

1. Open *Pages*, then *Advanced query*. On a phone it is under *More Pages options* (⋮).
2. Press *Add filter* and choose what the results must have.
3. Open *Saved views*, choose *Save current view…*, give it a name and press *Save*.

It is under *Saved views* from then on, on every device you sync. When you open it and change something, *Save changes to* its name, at the top of that menu, keeps the change.

## Adding structure later

Say you wrote about books for a year without a tag. Search for a word they share, open each page and add the tag, or select several lines on a page and press *Tag* in the bar that appears. To select them, press `Esc` in the first one, then hold `Ctrl` (`⌘` on a Mac) and click the others. Then add fields to the tag, one at a time, when a question comes up that they would answer.

You can also write a property as you type. Press `Shift+Enter` for a second line inside the block and write `author:: Richard Powers`.

Two habits keep this small. Give a tag a field only when you will fill it in. And when a tag has one thing on it after a month, delete the tag; your notes stay.

## Go further

- [Tags](../features/tags-and-links.md#tags): colours, renaming, and tags inside tags, such as `book/novel`.
- [Properties](../features/properties.md): the types, lists of values, and choices from a fixed set.
- [Query blocks](../features/tags-and-links.md#inline-query-blocks) and [Advanced query](../features/views.md#query-advanced-query): conditions, sorting, groups and boards.
- [Projects and meetings](projects-and-meetings.md) uses a query to list what is open.

## What it does not do

- A property does not calculate. A query can count and add up, but a field cannot hold a formula.
- Nothing is required: a row with empty cells is fine, and the app does not ask for them.
- A tag's name has no spaces. Use a dash: `#to-lend`.
