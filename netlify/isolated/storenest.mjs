if (!process.env.NODE_TEST_CONTEXT || process.env.NETLIFY)
  throw new Error("Isolated test fixture only");
export default (await import("../app/router.mjs")).default;
