# Errors

Fold reports every problem in a file at once. An error stops the build. A warning does not.

| Code | What is wrong | What to do |
| --- | --- | --- |
| FOLD001 | Fold cannot read this line | Follow the hint. Often a bracket, a closing tag or a type is missing |
| FOLD002 | A mistake in the TypeScript or HTML | Fix it at the marked place |
| FOLD003 | A state is read after it was changed, so it still has the old value | Put the new value in a `const` first and use that |
| FOLD004 | `this` in a component | Use the name directly |
| FOLD005 | Something other than a state is assigned | Make it a `state`, or use a new `const` |
| FOLD006 | A state changes while the component renders | Move the change into a function or an effect |
| FOLD007 | A state, prop or loaded data is changed in place | Assign a changed copy |
| FOLD008 | A name is used above its declaration | Move its line up |
| FOLD009 | A layout row has more or fewer cells than the first | Add or remove a cell. Use `.` for an empty one |
| FOLD010 | A layout area is not a rectangle | Put its cells next to each other |
| FOLD011 | The layout has a name with no tag | Add the tag, or remove the name |
| FOLD012 | A tag does not fit the layout | Add its name to the layout, or put it inside an area |
| FOLD013 | A repeated item has no `key` | Add a `key` that stays the same, such as an id |
| FOLD014 | An effect always changes a state that it reads | Use a `const`, or change it inside a condition |
| FOLD015 | Warning: nothing shows when loading fails | Add `error={...}` to `Each` |
| FOLD016 | Two things have the same name | Rename one |
| FOLD017 | `bind` cannot be used like this | Bind a state on an `input`, `select` or `textarea` |
| FOLD018 | `Each` is not complete | Give it `of` and one function |
| FOLD019 | A second layout has no `below`, or the first one has it | Fix the `below` option |
| FOLD020 | The result of changing a state is used | Change it in its own statement |
| FOLD021 | A hook is called in a function, a condition or the HTML | Call it in its own `const` |
| FOLD022 | A store is read without `use`, or `use` names something that is not there | Add `use cart` to the component, or import the store |
| FOLD023 | A shared value from before an `await` is written back | Read the value again after the `await` |
