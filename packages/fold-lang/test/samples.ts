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
declare function useWidth(): number;
declare function fetchRows(o: object, s: AbortSignal): Promise<string[]>;
`;

export const SAMPLES: [string, string][] = [...["App", "UsersPage", "Todo"].map((name): [string, string] => [name, example(name)]), ["Sink", KITCHEN_SINK]];
