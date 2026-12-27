# Fold

Fold is a small language for writing React. You write normal TypeScript and normal HTML, plus a few extra words: `state`, `load`, `effect` and `layout`, with `store` and `use` for state that components share. The compiler turns each `.fold` file into the React you would have written by hand, and reports common React mistakes while you type.

```tsx
import { searchUsers, type User } from "./api";

export component UsersPage(title: string = "Users") {
  state query = ""

  load users: User[] = searchUsers(query, signal) with { debounce: 250 }

  function clear() {
    query = "";
  }

  layout(columns: "220px 1fr", gap: 24) {
    header   header
    sidebar  results
  }

  <header>
    <h1>{title}</h1>
  </header>

  <sidebar>
    <input bind={query} placeholder="Search" />
    <button onClick={clear}>Clear</button>
  </sidebar>

  <results>
    <Each
      of={users}
      loading={<p>Loading...</p>}
      error={(error) => <p>{error.message}</p>}
      empty={<p>No users found.</p>}
    >
      {(user) => <p key={user.id}>{user.name}</p>}
    </Each>
  </results>
}
```

Components that are not parent and child can share state, with no provider and no props passed down:

```tsx
export store cart {
  state items: Item[] = []

  function add(item: Item) {
    items = [...items, item];
  }
}

export component Header() {
  use cart

  <h1>Cart ({cart.items.length})</h1>
}

export component AddButton(item: Item) {
  use cart

  <button onClick={() => cart.add(item)}>Add</button>
}
```

The VS Code extension draws the layout above the code. Click an area to jump to its HTML.

![The layout of a component shown above its code](docs/layout-panel.png)

## Try it

You need Node 22 or later. The packages are not on npm yet, so use this repository.

```sh
npm install
npm run build
npm run example      # the example app, at http://localhost:5173
npm run extension    # colors, errors and the layout picture in your editor
```

`npm run extension` installs into VS Code, Cursor, Windsurf and VSCodium, whichever you have. Reload the editor window afterwards. Until then, `.fold` files open as plain text. To install by hand, run **Extensions: Install from VSIX...** in the editor and choose `packages/vscode/fold-lang.vsix`.

## Use it in a Vite app

```js
// vite.config.js
import react from "@vitejs/plugin-react";
import fold from "fold-lang/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [fold(), react()] });
```

Then import a component with its file ending: `import { UsersPage } from "./UsersPage.fold"`.

To check types with TypeScript 7.1 or later, add this to `tsconfig.json` and run `tsc --runExternalCode`:

```json
{
  "compilerOptions": { "allowArbitraryExtensions": true },
  "contentMappers": [{ "package": "fold-lang" }]
}
```

## Command line

The command is `foldc`, because macOS and Linux already have a `fold`.

```sh
foldc check src                  # report problems
foldc eject src/App.fold         # print the React code
foldc eject src/App.fold --write # save it as App.tsx
```

`eject` is the way out. The result is plain React and TypeScript with no Fold code in it.

## Learn more

- [The language](docs/language.md)
- [Every error, with its fix](docs/errors.md)
- [Architecture and the AST](#architecture)

## What is not there yet

- A plugin for Next.js or webpack. Use `foldc eject` there.
- A formatter for `.fold` files.
- Stores on a server, and more than one copy of a store.
- Changing the compiler options, or reloading a `load` by hand. Add a state to its expression and change that.

## Architecture

Fold is a source-to-source compiler of about 3,000 lines of TypeScript. It reads a `.fold` file, builds a syntax tree, checks it, and prints React. It adds no runtime library: the output imports only from `react`.

### The pipeline

```mermaid
flowchart TD
  SRC["Counter.fold"] --> PARSE

  subgraph FRONT["Front end: understand the file"]
    PARSE["parser.ts + scanner.ts<br/>find Fold's own syntax"]
    BABEL["@babel/parser<br/>parse the TypeScript and HTML inside it"]
    AST[("Fold AST<br/>ast.ts")]
    PARSE <--> BABEL
    PARSE --> AST
  end

  AST --> ANALYSE
  subgraph MIDDLE["Analysis: check it"]
    ANALYSE["analyse.ts<br/>names, dependencies, 23 rules"]
    FACTS[("Names, dependencies<br/>and a list of edits")]
    ANALYSE --> FACTS
  end

  PARSE -. problems .-> DIAG["Diagnostics FOLD001 to FOLD023<br/>every tool below reports them"]
  ANALYSE -. problems .-> DIAG

  subgraph BACK["Back ends: print it"]
    REACT["react.ts<br/>React + TypeScript"]
    TYPES["types.ts<br/>code for the type checker only"]
    PREVIEW["preview.ts<br/>layout picture"]
    OUT["output.ts<br/>remembers where each piece came from"]
    REACT --> OUT
    TYPES --> OUT
  end

  FACTS --> REACT
  FACTS --> TYPES
  AST --> PREVIEW

  OUT --> VITE["vite.ts<br/>dev server, builds, hot reload"]
  OUT --> CLI["cli.ts<br/>foldc eject"]
  OUT --> TSC["mapper.ts<br/>TypeScript 7.1"]
  PREVIEW --> CODE["VS Code extension"]
```

There is one front end and several back ends. The editor, the build and the type checker all start from the same tree and the same rules, so they cannot disagree about what a file means.

### The AST

Fold's own tree covers only what Fold adds to the language. The code inside it, such as a function body or a tag, stays an ordinary [Babel node](https://babeljs.io/docs/babel-parser). `Embedded` is the joint between the two.

```mermaid
classDiagram
  direction TB
  class Span {
    start: number
    end: number
  }
  class Name {
    text: string
  }
  class Embedded {
    node: Babel node or null
  }
  class FoldFile
  class Component {
    name: Name
    exported: no, named or default
    typeParameters: Span or null
  }
  class Prop {
    name: Name
    type: Span
    initial: Span or null
    optional: boolean
    rest: boolean
  }
  class Statement {
    <<union>>
    comments: Span or null
  }
  class StateStatement {
    name: Name
    type: Span or null
    initial: Embedded
  }
  class ConstStatement {
    names: Name[]
    code: Embedded
  }
  class LoadStatement {
    name: Name
    type: Span
    value: Embedded
    when: Embedded or null
    debounce: Embedded or null
  }
  class FunctionStatement {
    name: Name
    code: Embedded
  }
  class EffectStatement {
    body: Embedded
  }
  class UseStatement {
    names: Name[]
  }
  class Store {
    name: Name
    exported: boolean
  }
  class Layout {
    rows: Name[][]
    columns: string or null
    rowSizes: string or null
    gap: string or null
    below: number or null
  }
  class Markup {
    tag: Name or null
  }

  FoldFile *-- "many" Component : components
  Component *-- "many" Prop : props
  Component *-- "many" Statement : statements
  Component *-- "many" Layout : layouts
  Component *-- "many" Markup : markup
  Statement <|-- StateStatement
  Statement <|-- ConstStatement
  Statement <|-- LoadStatement
  Statement <|-- FunctionStatement
  Statement <|-- EffectStatement
  Statement <|-- UseStatement
  FoldFile *-- "many" Store : stores
  Store *-- "many" Statement : statements
  Span <|-- Name
  Span <|-- Embedded
  Embedded <|-- Markup
```

`Component`, `Store`, `Prop`, `Statement` and `Layout` are spans too. The diagram leaves those lines out to stay readable. The full definition is in [`ast.ts`](packages/fold-lang/src/ast.ts).

Three decisions shape this tree:

- **Every node is a pair of offsets into the file.** Error positions, source maps, type errors and "click an area to jump to its code" all come from the same two numbers.
- **`node` can be `null`.** A piece with a syntax error keeps its place in the tree, so the rest of the file is still checked while you type.
- **The tree is never changed after parsing.** Later steps add facts beside it instead of rewriting it.

### One component, step by step

```tsx
export component Counter(step: number = 1) {
  state count = 0
  const double = count * 2

  function add() {
    count += step;
  }

  effect {
    document.title = `${double}`;
  }

  <button onClick={add}>{double}</button>
}
```

**1. Parse.** This is the real tree for that file. Yellow nodes are Fold's and blue nodes are Babel's. The numbers are offsets.

```mermaid
flowchart TD
  F["FoldFile"] --> C["Component Counter<br/>0 to 227, exported: named"]
  C --> P["Prop step<br/>25 to 41"]
  C --> S["StateStatement count<br/>47 to 62"]
  C --> K["ConstStatement double<br/>65 to 89"]
  C --> A["FunctionStatement add<br/>93 to 132"]
  C --> E["EffectStatement<br/>136 to 182"]
  C --> M["Markup button<br/>186 to 225"]
  S --> S1["NumericLiteral<br/>61 to 62"]
  K --> K1["VariableDeclaration<br/>65 to 89"]
  A --> A1["FunctionDeclaration<br/>93 to 132"]
  E --> E1["BlockStatement<br/>143 to 182"]
  M --> M1["JSXElement<br/>186 to 225"]
  classDef fold fill:#fff3bf,stroke:#b08900,color:#1c1f23
  classDef babel fill:#d0ebff,stroke:#1971c2,color:#1c1f23
  class F,C,P,S,K,A,E,M fold
  class S1,K1,A1,E1,M1 babel
```

**2. Analyse.** The compiler works out three things and leaves the tree alone:

| Fact | Result |
| --- | --- |
| Names | `step` is a prop, `count` is state, `double` is a const, `add` is a function |
| Dependencies | `double` needs `count`, and the effect needs `double` |
| Edits | From 114 to 127, `count += step` changes the state `count` |

**3. Print.** The printer copies your code and replaces only the places in the edit list.

```tsx
import { useEffect, useState } from "react";

export function Counter({ step = 1 }: { step?: number }) {
  const [count, setCount] = useState(0);

  const double = count * 2;

  function add() {
    setCount((count) => count + step);
  }

  useEffect(() => {
    document.title = `${double}`;
  }, [double]);

  return <button onClick={add}>{double}</button>;
}
```

### How each part works

**Scanner and parser.** Fold's words are not valid TypeScript, so a standard parser rejects the file. Writing a full TypeScript parser would be a huge job. Fold does neither:

1. `scanner.ts` knows only where strings, templates, comments, regular expressions, brackets and tags end.
2. `parser.ts` is a recursive descent parser. It uses the scanner to find where each Fold statement starts and stops.
3. Each piece inside a statement goes to Babel with its starting offset, so Babel's positions are already correct for the whole file.

After a mistake, the parser continues at the next line that clearly starts a statement. One typo gives one error and does not hide the others.

**Analysis.** `analyse.ts` walks the Babel nodes with scopes, so a local variable named `count` is not mistaken for the state `count`. Two parts do the most work:

- *Dependencies.* The compiler collects the names that each effect, `load` and `const` reads. If an effect calls a function of the component, it depends on what that function reads.
- *Reading state too early (FOLD003).* After `count = 1`, a read of `count` still gives the old value in React. The rule looks for reads that come after a change in the same function. It ignores code that cannot run after it, such as the other side of an `if`, and it also catches the next turn of a loop.

Edits come in four kinds: a state change, a `bind`, an `<Each>` and a place that reads a store.

**React output.** `react.ts` turns each part of the tree into plain React:

| Fold | React |
| --- | --- |
| `state x = 0` | `useState(0)`, or `useState(() => ...)` when the value calls something |
| `x += 1` | `setX((x) => x + 1)` |
| `effect { }` | `useEffect` with its dependencies filled in |
| `const` | A plain `const`, or `useMemo` when an effect or `load` needs a stable object |
| `load` | State for the answer, and an effect with an `AbortController` and an optional timer |
| `<Each>` | Conditions on the status, and `.map()` |
| `bind={x}` | `value` or `checked`, and `onChange` |
| `store` | A module variable for each state, and a setter that also updates the consts that depend on it |
| `use cart` | One `useSyncExternalStore` hook for each value the component shows |
| `layout` | CSS grid areas in a React 19 `<style>` tag |

Generated names avoid the names in your file. If you already have a `setCount`, Fold uses `setCount2`.

**Loading without races.** Each answer is stored with the inputs it was made for. It counts only while those inputs are current, so a slow old answer can never replace a new one.

```mermaid
stateDiagram-v2
  [*] --> loading
  [*] --> idle : when is false
  idle --> loading : when becomes true
  loading --> ready : answer for the current inputs
  loading --> error : request failed
  ready --> loading : an input changed
  error --> loading : an input changed
  loading --> idle : when becomes false
  ready --> idle : when becomes false
  error --> idle : when becomes false
```

**Shared state.** The parser reads a `store` with the same code as a component body, so `state`, `const` and `function` mean the same in both. The compiler knows which consts depend on each state, so a setter recalculates only those. In a component, it separates two kinds of reads:

- A read that shows on the page, or that an effect depends on, becomes a hook. React then renders the component again when that value changes.
- A read in an event handler stays as it is and gets the latest value.

```mermaid
flowchart LR
  CLICK["Click in AddButton<br/>cart.add(item)"] --> SET["setItems in the store<br/>saves items, recalculates total"]
  SET --> PUBLISH["publish<br/>tells every connected component"]
  PUBLISH --> H["Header shows cart.items<br/>changed: renders again"]
  PUBLISH --> N["Note shows cart.note<br/>same value: does nothing"]
```

**Source maps.** `output.ts` builds the text from pieces. Each piece is generated, copied from the source, or a replacement for a place in the source. That record becomes a version 3 source map with one entry per word. The build output is not formatted, because formatting would move the words. Only `foldc eject` formats.

**Type checking.** TypeScript does not know Fold, so `types.ts` prints a second version of the file. It is never run. Your expressions are copied without changes, which lets each type error point at the right word in the `.fold` file.

```mermaid
sequenceDiagram
  participant T as TypeScript 7.1
  participant M as mapper.ts
  participant C as Fold compiler
  T->>M: transform Counter.fold
  M->>C: compileTypes(source)
  C-->>M: TypeScript code, positions, Fold errors
  M-->>T: the same, in TypeScript's format
  T->>T: check types and move each error back to the .fold file
```

**Vite.** The plugin serves `Counter.fold` under the name `Counter.fold.tsx`. Other tools see an ordinary React file, so hot reload needs no special support.

**VS Code.** The extension contains the same compiler. On each change it runs the rules, and redraws the layout picture from the tree. If the layout has a mistake, the last good picture stays and the problem shows above it.

### Decisions and their costs

| Decision | Why | Cost |
| --- | --- | --- |
| A small parser of our own, with Babel for the insides | New syntax without a full TypeScript parser | The scanner must agree with TypeScript about where strings and tags end |
| Edits on copied text, not a rewritten tree | Comments and formatting survive, and positions stay exact | The printer has to place each edit itself |
| Plain React output, no runtime | Easy to leave, and React tools keep working | The generated code for `load` is long |
| A separate version for the type checker | Type errors land on your words, not on generated code | Two printers have to stay in step |
| `use cart` is written out, not guessed | You see what a component is connected to, and each file compiles on its own | One more line in each component |
| `const` instead of a new word for derived values | One less thing to learn | The compiler decides when `useMemo` is needed |

One known gap: the `react-hooks/exhaustive-deps` lint rule may complain about ejected code when an effect calls a function of the component. The rule wants the function in the list, but that would run the effect on every render.

### How it is tested

`npm test` runs 142 tests:

- **Rules:** each error has an example of code it must reject, and a set of valid code checks for false alarms.
- **Behavior:** compiled components run in a simulated browser, including old answers that arrive late, and siblings that share a store.
- **Other tools:** the output goes through `tsc`, the React hooks lint rules and the React Compiler.
- **Positions:** source maps and type errors must point at the exact word.
- **Build:** real Vite builds, and a hot reload on a dev server.
- **Half-written files:** thousands of cut or damaged versions of the examples must give errors, never a crash.

## Work on Fold

| Folder | What it holds |
| --- | --- |
| `packages/fold-lang` | The compiler, the Vite plugin, the `foldc` command and the TypeScript mapper |
| `packages/vscode` | The VS Code extension |
| `examples/vite-app` | An example app |

Run `npm test` before you push.
