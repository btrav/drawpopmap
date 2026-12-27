import { loadPlaces, type Match } from "./search";

/** Set up the place search: a button that opens a box, with the best matches below it. */
export function searchBox(onPick: (match: Match) => void) {
  const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(id)!;
  const open = find<HTMLButtonElement>("#search-open");
  const form = find<HTMLFormElement>("#search-form");
  const input = find<HTMLInputElement>("#search-input");
  const list = find("#search-list");
  const status = find("#status");

  const close = () => {
    const hadFocus = form.contains(document.activeElement);
    form.hidden = true;
    open.hidden = false;
    input.value = "";
    list.replaceChildren();
    if (hadFocus) open.focus();
  };
  const say = (text: string) => {
    const line = document.createElement("li");
    line.textContent = status.textContent = text;
    list.replaceChildren(line);
  };
  const pick = (match: Match) => {
    close();
    status.textContent = `Showing ${match.name}`;
    onPick(match);
  };

  let found: Match[] = [];
  const update = async () => {
    const typed = input.value;
    found = [];
    try {
      const search = await loadPlaces();
      if (form.hidden || input.value !== typed) return; // They typed on.
      found = search(typed);
    } catch (error) {
      console.error(error);
      return say("The search didn't load. Check your connection.");
    }
    if (!typed.trim()) return list.replaceChildren();
    if (!found.length) return say("No place found. Try a city, a state or a country.");
    status.textContent = `${found.length} ${found.length === 1 ? "place" : "places"} found`;
    list.replaceChildren(
      ...found.map((match) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = match.name;
        if (match.region) {
          const region = document.createElement("span");
          region.textContent = match.place ? ` region, ${match.region}` : ` ${match.region}`; // A city can have the same name.
          button.append(region);
        }
        button.addEventListener("click", () => pick(match));
        const line = document.createElement("li");
        line.append(button);
        return line;
      }),
    );
  };

  open.addEventListener("click", () => {
    open.hidden = true;
    form.hidden = false;
    input.focus();
    void update(); // Load the list while they type.
  });
  input.addEventListener("input", () => void update());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await update();
    if (found[0]) pick(found[0]);
  });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
    const items = [input, ...list.querySelectorAll("button")];
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (!step || at < 0) return;
    event.preventDefault();
    items[Math.min(Math.max(at + step, 0), items.length - 1)]!.focus();
  });
  // Tapping the map or another button puts it away.
  document.addEventListener("pointerdown", ({ target }) => {
    if (!form.hidden && !form.contains(target as Node)) close();
  });
  open.hidden = false;
}
