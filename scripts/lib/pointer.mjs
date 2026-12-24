/** JSON Pointer (RFC 6901) to a member of the value at `pointer`. */
export const memberPointer = (pointer, key) =>
  `${pointer}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;
