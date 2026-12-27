import { readFileSync } from "node:fs";

export const example = (name: string) => readFileSync(new URL(`../../../examples/vite-app/src/${name}.fold`, import.meta.url), "utf8");

/** Uses every feature of the language at once. */
export const KITCHEN_SINK = `
export component Sink(filters: string[] = [], onSave: (n: number) => void) {
  state form = { email: "", age: 1 }
  state count = 0
  state step = 1
  const options = { filters, email: form.email }
  const width = useWidth()
  function label() {
    return options.email + count;
  }
  load rows: string[] = fetchRows(options, signal) with { when: count > 0 }
  effect {
    document.title = label();
  }
  function add() {
    count += step + 1;
    onSave(step);
  }
  <input bind={form.email} />
  <input type="number" bind={step} />
  <button onClick={add}>{width}</button>
  <Each of={rows} idle="Nothing yet" loading={<i>...</i>} error={(e) => <b title={e.name}>{e.message}</b>}>
    {(row) => <p key={row}>{row}</p>}
  </Each>
}
export store settings {
  state theme: "light" | "dark" = "light"
  state user: { name: string; address: { city: string } } | null = null
  state seen = new Set<number>()
  const isDark = theme === "dark"
  function see(id: number) {
    seen = new Set(seen).add(id);
  }
  function wasSeen(id: number) {
    return seen.has(id);
  }
}
export component Settings(id: number) {
  use settings
  effect {
    document.title = settings.theme;
    settings.see(id);
  }
  <select bind={settings.theme}><option value="light">Light</option></select>
  <p onClick={() => { settings.theme = "dark"; }}>{settings.wasSeen(id) ? "seen" : "new"} {settings.user?.name}</p>
}
declare function useWidth(): number;
declare function fetchRows(o: object, s: AbortSignal): Promise<string[]>;
`;

export const SAMPLES: [string, string][] = [...["App", "UsersPage", "Todo", "Shop", "cart"].map((name): [string, string] => [name, example(name)]), ["Sink", KITCHEN_SINK]];
