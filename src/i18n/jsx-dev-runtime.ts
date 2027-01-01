import { Fragment, jsx, jsxs } from "./jsx-runtime.ts";
export { Fragment };
export const jsxDEV = (type: never, props: Record<string, unknown>, key: string | undefined, many: boolean) => (many ? jsxs : jsx)(type, props, key);
