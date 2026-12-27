import { describe, expect, test } from "vitest";
import { check, compile } from "../src/index.ts";

/** Wraps lines in a component. `«...»` marks where the problem must be reported. */
function problems(marked: string) {
  const body = marked.includes("component ") ? marked : `component Demo(title: string, items: string[]) {\n${marked}\n}\n`;
  const start = body.indexOf("«");
  const source = `${body.replace(/[«»]/g, "")}\nexport store cart {\n  state items = [1]\n  state count = 0\n  state owner = { name: "" }\n}\n`;
  const found = check(source);
  return { found, first: found[0], at: found[0] && source.slice(found[0].start, found[0].end), start, line: found[0] && source.slice(0, found[0].start).split("\n").length };
}

const HTML = "\n<p>Hi</p>";

const RULES: [string, string, string][] = [
  ["unknown word", `«stat» count = 0${HTML}`, "FOLD001"],
  ["let", `«let» count = 0${HTML}`, "FOLD001"],
  ["return", `«return» <p>Hi</p>`, "FOLD001"],
  ["unclosed tag", `<div>\n«<label»>Hi\n</div>`, "FOLD001"],
  ["no HTML", `component «Empty»() {\nstate a = 1\n}`, "FOLD001"],
  ["lowercase component", `component «demo»() {\n<p>Hi</p>\n}`, "FOLD001"],
  ["prop without a type", `component Demo(«title») {\n<p>{title}</p>\n}`, "FOLD001"],
  ["load without a type", `load «users» = get(signal)${HTML}`, "FOLD001"],
  ["function without a brace", `function «clear»()\n  title;\n\n<p>Hi</p>`, "FOLD001"],
  ["store value without use", `const n = «cart».items.length${HTML}`, "FOLD022"],
  ["use of something unknown", `use «basket»${HTML}`, "FOLD022"],
  ["push on a store list", `use cart\nfunction f() {\n«cart.items.push»(1);\n}${HTML}`, "FOLD007"],
  ["write inside a store value", `use cart\nfunction f() {\n«cart.owner.name» = "x";\n}${HTML}`, "FOLD007"],
  ["change a store while rendering", `use cart\nconst a = («cart.count = 1»)${HTML}`, "FOLD006"],
  ["old store value after an await", `use cart\nasync function f() {\nconst old = cart.items;\nawait g();\ncart.items = [...«old», 1];\n}${HTML}`, "FOLD023"],
  ["typo in TypeScript", `const a = 1 +* 2${HTML}`, "FOLD002"],
  ["read after write", `state n = 0\nfunction f() {\nn = 1;\nconsole.log(«n»);\n}${HTML}`, "FOLD003"],
  ["read after write in a later callback", `state n = 0\nfunction f() {\nn = 1;\nsetTimeout(() => console.log(«n»));\n}${HTML}`, "FOLD003"],
  ["read in the next turn of a loop", `state n = 0\nfunction f() {\nfor (const i of [1, 2]) {\nn = «n» + i;\n}\n}${HTML}`, "FOLD003"],
  ["this", `function f() {\nconsole.log(«this»);\n}${HTML}`, "FOLD004"],
  ["assign to a prop", `function f() {\n«title» = "x";\n}${HTML}`, "FOLD005"],
  ["assign to a const", `const a = 1\nfunction f() {\n«a» = 2;\n}${HTML}`, "FOLD005"],
  ["destructure into state", `state a = 1\nfunction f() {\n«[a]» = [2];\n}${HTML}`, "FOLD005"],
  ["write while rendering", `state n = 0\n<p>{«n++»}</p>`, "FOLD006"],
  ["write inside map", `state n = 0\n<ul>{items.map((i) => { «n++»; return <li key={i}>{i}</li>; })}</ul>`, "FOLD006"],
  ["write to a field", `state user = { name: "" }\nfunction f() {\n«user.name» = "x";\n}${HTML}`, "FOLD007"],
  ["push on a state", `state list: string[] = []\nfunction f() {\n«list.push»("x");\n}${HTML}`, "FOLD007"],
  ["sort on a prop", `const sorted = «items.sort»()${HTML}`, "FOLD007"],
  ["add on a Set", `state seen = new Set<string>()\nfunction f() {\n«seen.add»("x");\n}${HTML}`, "FOLD007"],
  ["used before declared", `const a = «b» + 1\nconst b = 2${HTML}`, "FOLD008"],
  ["uneven row", `layout {\na a\n«b»\n}\n<a>x</a>\n<b>y</b>`, "FOLD009"],
  ["broken area", `layout {\n«a» b a\n}\n<a>x</a>\n<b>y</b>`, "FOLD010"],
  ["area without a tag", `layout {\na «side»\n}\n<a>x</a>`, "FOLD011"],
  ["tag without an area", `layout {\na\n}\n<a>x</a>\n<«b»>y</b>`, "FOLD012"],
  ["item without a key", `<ul><Each of={items}>{(i) => <«li»>{i}</li>}</Each></ul>`, "FOLD013"],
  ["map without a key", `<ul>{items.map((i) => <«li»>{i}</li>)}</ul>`, "FOLD013"],
  ["endless effect", `state n = 0\neffect {\n«n = n + 1»;\n}${HTML}`, "FOLD014"],
  ["same name twice", `state title = ""${HTML}`, "FOLD016"],
  ["bind to a prop", `<input «bind={title}» />`, "FOLD017"],
  ["bind on a component", `state a = ""\n<Field «bind={a}» />`, "FOLD017"],
  ["bind with value", `state a = ""\n<input bind={a} «value="x"» />`, "FOLD017"],
  ["loading on a plain list", `<Each of={items} loading={«<p>...</p>»}>{(i) => <p key={i}>{i}</p>}</Each>`, "FOLD018"],
  ["second layout without a size", `layout {\na\n}\n«layout» {\na\n}\n<a>x</a>`, "FOLD019"],
  ["use the result of a write", `state n = 0\nfunction f() {\nconst m = («n = 1»);\nreturn m;\n}${HTML}`, "FOLD020"],
  ["hook in a function", `function f() {\n«useThing»();\n}${HTML}`, "FOLD021"],
  ["hook in a condition", `const a = title ? «useThing»() : null${HTML}`, "FOLD021"],
];

describe("rules", () => {
  test.each(RULES)("%s", (_name, marked, code) => {
    const { found, first, start } = problems(marked);
    expect(found.map((d) => d.code)).toEqual([code]);
    if (start !== -1) expect(first!.start).toBe(start);
  });

  test("a failed load without an error view is a warning", () => {
    const { found } = problems(`load users: string[] = get(signal)\n<Each of={users}>{(u) => <p key={u}>{u}</p>}</Each>`);
    expect(found).toMatchObject([{ code: "FOLD015", severity: "warning" }]);
  });

  test("a component that is never closed", () => {
    const { found } = problems(`component Demo() {\n  <p>Hi</p>\n`);
    expect(found.map((d) => d.message)).toEqual(['Demo is never closed. Add "}" at its end.']);
  });

  test("reports every mistake, not only the first", () => {
    const { found } = problems(`stat a = 1\nstate b = 1 +* 2\nstate c = 0\nfunction f() {\nc = 1;\nconsole.log(c);\n}${HTML}`);
    expect(found.map((d) => d.code)).toEqual(["FOLD001", "FOLD002", "FOLD003"]);
  });

  test("keeps going in the next component", () => {
    const { found } = problems(`component A() {\n  <p>\n}\n\ncomponent B() {\n  stat x = 1\n  <p>Hi</p>\n}`);
    expect(found.map((d) => d.code)).toEqual(["FOLD001", "FOLD001"]);
  });

  test("one mistake in a state gives one error, not one for each use", () => {
    expect(problems(`stat a = ""\n<input bind={a} />`).found.map((d) => d.code)).toEqual(["FOLD001"]);
  });

  test("produces no code when there is an error", () => {
    expect(compile("component A() {}").code).toBe("");
  });
});

const STORE_RULES: [string, string, string][] = [
  ["HTML in a store", `store s {\n  state a = 1\n  «<»p>Hi</p>\n}`, "FOLD001"],
  ["effect in a store", `store s {\n  «effect» { }\n}`, "FOLD001"],
  ["capital letter", `store «Cart» {\n  state a = 1\n}`, "FOLD001"],
  ["two names in a const", `store s {\n  state a = [1, 2]\n  «const [b, c] = a»\n}`, "FOLD001"],
  ["push", `store s {\n  state a: number[] = []\n  function f() {\n    «a.push»(1);\n  }\n}`, "FOLD007"],
  ["assign to a const", `store s {\n  const a = 1\n  function f() {\n    «a» = 2;\n  }\n}`, "FOLD005"],
  ["used before declared", `store s {\n  const b = «a» + 1\n  state a = 1\n}`, "FOLD008"],
  ["hook", `store s {\n  const b = «useThing»()\n}`, "FOLD021"],
  ["reserved name", `store s {\n  state «useValue» = 1\n}`, "FOLD016"],
  ["another store in a const", `import { cart } from "./cart.fold";\nstore s {\n  const b = «cart».total\n}`, "FOLD022"],
  ["old value after an await", `store s {\n  state a = [1]\n  async function f() {\n    const old = a;\n    const n = await g();\n    a = [...«old», n];\n  }\n}`, "FOLD023"],
  ["await in the middle of a change", `store s {\n  state a = [1]\n  async function f() {\n    a = [...«a», await g()];\n  }\n}`, "FOLD023"],
  ["await after +=", `store s {\n  state n = 1\n  async function f() {\n    «n» += await g();\n  }\n}`, "FOLD023"],
  ["never closed", `store «s» {\n  state a = 1\n`, "FOLD001"],
];

describe("stores", () => {
  test.each(STORE_RULES)("%s", (_name, marked, code) => {
    const found = check(marked.replace(/[«»]/g, ""));
    expect(found.map((d) => d.code)).toEqual([code]);
    expect(found[0]!.start).toBe(marked.indexOf("«"));
  });

  test.each([
    ["reading a value after changing it", `n = 1;\nconsole.log(n);`],
    ["reading the value after an await", `const x = await g();\na = [...a, x];`],
    ["replacing the value with an answer", `a = await save(a);`],
    ["an old value that is only compared", `const before = a;\nawait g();\nif (before !== a) n = 1;`],
  ])("allows %s", (_name, body) => {
    expect(check(`store s {\nstate a = [1]\nstate n = 0\nasync function f() {\n${body}\n}\n}`)).toEqual([]);
  });
});

const ALLOWED: [string, string][] = [
  ["branches that cannot both run", `state n = 0\nfunction f(a: boolean) {\nif (a) {\nn = 1;\n} else {\nconsole.log(n);\n}\n}${HTML}`],
  ["an early return", `state n = 0\nfunction f(a: boolean) {\nif (a) {\nn = 1;\nreturn;\n}\nconsole.log(n);\n}${HTML}`],
  ["a local with the same name", `state n = 0\nfunction f(n: number) {\nn = n + 1;\nreturn n;\n}${HTML}`],
  ["two updates that add up", `state n = 0\nfunction f() {\nn++;\nn++;\n}${HTML}`],
  ["a timer that counts", `state n = 0\neffect {\nconst t = setInterval(() => n++, 1000);\nreturn () => clearInterval(t);\n}${HTML}`],
  ["changing a copy", `const sorted = [...items].sort()${HTML}`],
  ["push on something that is not a list", `const router = useRouter()\nfunction f() {\nrouter.push("/");\n}${HTML}`],
  ["a write in an event", `state n = 0\n<button onClick={() => n++}>{n}</button>`],
  ["a write in an event inside a list", `state n = ""\n<ul>{items.map((i) => <li key={i} onClick={() => { n = i; }}>{i}</li>)}</ul>`],
  ["an effect above what it reads", `effect {\nconsole.log(a);\n}\nstate a = 1${HTML}`],
  ["this in a class", `function f() {\nclass A { x = 1; m() { return this.x; } }\nreturn new A();\n}${HTML}`],
  ["values over several lines", `const a = title\n  .trim()\n  .toUpperCase()\nconst b =\n  a\nconst c = a\n  ? 1\n  : 2${HTML}`],
  ["comparisons and generics", `const a = items.length < 3 && items.length > 1\nconst b = new Map<string, number>()\nconst c = 4 / 2 / 1${HTML}`],
  ["regular expressions and quotes", `const a = /["'{]/.test(title)\nconst b = \`\${title} "quoted"\`${HTML}`],
  ["comments with brackets", `// it's a { test\n/* don't } */\nstate a = 1 // isn't it (\n<p>{/* can't */}Don't stop</p>`],
  ["comments after values", `const url = "https://a.b" // it ends with (\nconst b = title + // why +\n  "x"\nconst c = 1 // see http://x.y =\n<p>{url}{b}{c}</p>`],
  ["reading a store in an event", `use cart\nfunction f() {\ncart.count++;\nconsole.log(cart.count);\n}${HTML}`],
  ["a local with the name of a store", `const n = items.map((cart) => cart.length)${HTML}`],
  ["semicolons", `state a = 1;\nconst b = a;\n<p>{b}</p>`],
  ["everything from one line", `component A() { <p>Hi</p> }`],
];

describe("valid code", () => {
  test.each(ALLOWED)("%s", (_name, body) => expect(problems(body).found).toEqual([]));
});
