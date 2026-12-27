# How the compiler works

```
.fold file
   |  scanner.ts, parser.ts   finds Fold's own syntax, hands the rest to Babel
   v
Fold tree (ast.ts)
   |  analyse.ts              names, dependencies, rules
   v
Analysed components
   |-- react.ts    React and TypeScript, with a source map
   |-- types.ts    a copy that only TypeScript sees
   '-- preview.ts  the layout picture
```

**Parser.** `scanner.ts` only knows where strings, comments, brackets and tags end. `parser.ts` uses it to split a component into statements, then gives each piece of TypeScript or HTML to Babel. Every node keeps its offset in the file. After a mistake, the parser continues at the next line that starts a statement, so one typo does not hide the others.

**Tree.** A `Component` has props, statements, layouts and markup. A statement is a `state`, `const`, `load`, `function` or `effect`. Pieces of TypeScript are ordinary Babel nodes.

**Analysis.** For each statement it finds the names that are read and changed, and respects inner variables with the same name. It never edits the tree. It returns a list of edits: a state change, a `bind` or an `Each`, each with its place in the file.

**React output.** `react.ts` copies your code as it is and applies the edits. `output.ts` remembers where every copied word came from and makes the source map from that. Nothing is formatted at this stage, because that would break the map. Only `foldc eject` formats.

**Types.** `types.ts` writes a second version in which your code is copied without changes, so each type error lands on the right word. `mapper.ts` serves it to TypeScript 7.1 through its content mapper feature.

**Vite.** `vite.ts` serves `App.fold` under the name `App.fold.tsx`. The React plugin, hot reload and the React Compiler then treat it as any other component.

## Choices worth knowing

- Effects are printed after everything else, so they can read any name in the component.
- An effect that calls one of the component's functions depends on what that function reads, not on the function. The `react-hooks/exhaustive-deps` lint rule may ask for the function in ejected code. Adding it would run the effect on every render.
- A `const` that builds a new object gets `useMemo` if an effect or a `load` depends on it. Without that, the effect would run on every render.
- Each `load` stores its answer together with the values it was made for. The answer counts only while those values are current.
- The class name of a layout contains a short hash, so two components with the same name do not share styles.

## Tests

`npm test` checks the rules, the generated code, its behavior in a simulated browser, types through the real `tsc`, Vite builds and hot reload. It also runs the React hooks lint rules and the React Compiler on the output, and feeds the compiler thousands of half-written files.
