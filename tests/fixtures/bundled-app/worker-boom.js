// Fixture Worker (boom): loads clean; one control throws when pressed (only a click fuzz finds it).
export default { fetch: () => new Response(`<!doctype html><title>fixture</title><button id="ok">fine</button><button id="boom" onclick="nope.undefinedFunction()">boom</button>`, { headers: { 'content-type': 'text/html' } }) };
