# The Fold language

A `.fold` file is a TypeScript file that can also contain components. Imports, types and helper functions work as usual, and one file can hold several components.

## Components and props

```tsx
export component Greeting(name: string, size: number = 16, note?: string) {
  <p style={{ fontSize: size }}>Hello {name} {note}</p>
}
```

- Props look like function parameters. Each one needs a type.
- The HTML goes directly in the component, with no `return`. Several tags in a row are fine.
- Take all other props with `...rest: ComponentProps<"button">`.

## `state`: a value that changes

```tsx
state count = 0
state user: User | null = null

function add() {
  count++;
}
```

Change it with a plain assignment inside a function, an effect or an event. `count += 1` always adds to the latest value, so two in a row add 2.

An assignment takes effect on the next render, as in React. Reading the state after you assign it is an error, because you would get the old value.

React only sees whole new values, so changing something inside a state is an error too:

```tsx
items = [...items, item];         // not items.push(item)
user = { ...user, name: "Ada" };  // not user.name = "Ada"
```

## `const`: a value worked out from others

```tsx
const left = items.filter((item) => !item.done).length
```

It is worked out again on every render. Use it for hooks as well: `const box = useRef<HTMLDivElement>(null)`.

## `load`: data from somewhere else

```tsx
load users: User[] = searchUsers(query, signal)
  with { debounce: 250, when: query !== "" }
```

- It loads again when a value in the expression changes.
- `signal` cancels the old request. Pass it on to `fetch`.
- An old answer never replaces a newer one, even if the request ignores `signal`.
- `debounce` waits that many milliseconds. `when` loads only if it is true. Both are optional.

The result has a `status`:

| `status` | Also has |
| --- | --- |
| `"idle"`: `when` is false | |
| `"loading"` | |
| `"error"` | `error` |
| `"ready"` | `data` |

Show a list with `Each`, or check the status for a single thing:

```tsx
{user.status === "ready" && <h1>{user.data.name}</h1>}
```

## `<Each>`: repeat HTML

```tsx
<Each of={users} loading={<Spinner />} error={(error) => <p>{error.message}</p>} empty={<p>Nobody.</p>}>
  {(user) => <li key={user.id}>{user.name}</li>}
</Each>
```

`of` is loaded data or any list. `loading`, `error` and `idle` are for loaded data. `empty` works for both. Each item needs a `key`.

## `bind`: connect a form control to state

```tsx
<input bind={query} />
<input type="number" bind={age} />
<input type="checkbox" bind={agreed} />
<input type="radio" name="size" value="large" bind={size} />
<select bind={country}>...</select>
<input bind={form.email} />
```

It works on `input`, `select` and `textarea`. An empty number field gives `NaN`, as in the browser.

## `effect`: reach outside React

```tsx
effect {
  document.title = `${left} left`;
}
```

It runs after a render in which a value it reads has changed. You never list those values. Return a function to clean up.

## `layout`: a map of the page

```tsx
layout(columns: "220px 1fr", gap: 16) {
  header   header
  sidebar  results
  .        footer
}

layout(below: 640) {
  header
  sidebar
  results
  footer
}
```

Each name is an area, and each area has one tag with the same name below the map. Repeat a name to make the area wider or taller. A dot is an empty cell.

| Option | Meaning |
| --- | --- |
| `columns`, `rows` | Sizes, as in CSS grid |
| `gap` | Space between areas, in pixels or as CSS text |
| `below` | Use this map on screens narrower than this many pixels |

`header`, `footer`, `main`, `nav`, `aside`, `section`, `article`, `form`, `figure`, `ul` and `ol` keep their HTML meaning. `sidebar` becomes `aside`. Every other name becomes a `div`.
