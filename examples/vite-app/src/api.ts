export interface User {
  id: number;
  name: string;
  team: string;
  active: boolean;
}

const USERS: User[] = [
  { id: 1, name: "Ada Park", team: "Design", active: true },
  { id: 2, name: "Ben Ortiz", team: "Engineering", active: true },
  { id: 3, name: "Chen Wu", team: "Engineering", active: false },
  { id: 4, name: "Dina Shah", team: "Support", active: true },
];

/** Stands in for a real server. Search for "fail" to see an error. */
export function searchUsers(query: string, activeOnly: boolean, signal: AbortSignal): Promise<User[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (query === "fail") reject(new Error("The server did not answer."));
      else resolve(USERS.filter((u) => u.name.toLowerCase().includes(query.toLowerCase()) && (u.active || !activeOnly)));
    }, 400);
    signal.addEventListener("abort", () => clearTimeout(timer));
  });
}
