/** A string (captured when it is a property name) or a bracket. Only meaningful in text that is valid JSON. */
const TOKEN = /("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|[{}[\]]/g;

/**
 * Parses JSON, and refuses an object that gives one name twice. `JSON.parse` keeps the last value
 * without a word, so a person reading the file and the program would see different data.
 */
export function parseJson(text) {
  const value = JSON.parse(text);
  const open = []; // the names seen so far in each open object, or null for an open array
  for (const [token, string, colon] of text.matchAll(TOKEN)) {
    if (token === "{") open.push(new Set());
    else if (token === "[") open.push(null);
    else if (token === "}" || token === "]") open.pop();
    else if (colon !== undefined) {
      const names = open.at(-1);
      const name = JSON.parse(string);
      if (names.has(name)) throw new SyntaxError(`one object has two properties named ${JSON.stringify(name)}`);
      names.add(name);
    }
  }
  return value;
}
