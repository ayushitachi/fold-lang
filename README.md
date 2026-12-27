# Fold

Fold is a small language for writing React. You write normal TypeScript and normal HTML, plus four extra words: `state`, `load`, `effect` and `layout`. The compiler turns each `.fold` file into the React you would have written by hand, and reports common React mistakes while you type.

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

The VS Code extension draws the layout above the code. Click an area to jump to its HTML.

![The layout of a component shown above its code](docs/layout-panel.png)

## Try it

You need Node 22 or later. The packages are not on npm yet, so use this repository.

```sh
npm install
npm run build
npm run example      # the example app, at http://localhost:5173
npm run extension    # builds packages/vscode/fold-lang.vsix
code --install-extension packages/vscode/fold-lang.vsix
```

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
- [How the compiler works](docs/how-it-works.md)

## What is not there yet

- A plugin for Next.js or webpack. Use `foldc eject` there.
- A formatter for `.fold` files.
- Changing the compiler options, or reloading a `load` by hand. Add a state to its expression and change that.

## Work on Fold

| Folder | What it holds |
| --- | --- |
| `packages/fold-lang` | The compiler, the Vite plugin, the `foldc` command and the TypeScript mapper |
| `packages/vscode` | The VS Code extension |
| `examples/vite-app` | An example app |

Run `npm test` before you push.
