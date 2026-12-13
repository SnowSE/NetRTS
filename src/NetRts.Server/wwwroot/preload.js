// Everything a module fetched on demand will import, asked for at once.
//
// A browser learns what a module imports only when the module has arrived, so a page fetched with
// import('./spectate.js') used to come down one round trip per level of imports: the match page in 3D was
// a dozen trips for its seventy files. The server reads the import graph out of the files (ModuleGraph.cs)
// and puts it in the page; here each module's whole list is asked for the moment the module is.
//
// While developing, the page names plain addresses and carries no graph: nothing is preloaded.
const box = document.getElementById('module-needs');
const graph = box ? JSON.parse(box.textContent) : null;   // { under: '/v/…/', files: [path], needs: { path: [index into files] } }

function ask(path) {
  const needs = graph.needs[path];
  if (!needs) return;
  delete graph.needs[path];   // once: a module the browser has is never fetched again
  for (const i of needs) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = graph.under + graph.files[i];
    document.head.append(link);
  }
}

/**
 * Call just before import(), with the caller's import.meta.url and the same specifiers it is about to
 * import: they and everything they import are asked for side by side.
 */
export function preloadModules(from, ...specifiers) {
  if (!graph) return;
  for (const specifier of specifiers) {
    const path = new URL(specifier, from).pathname;
    if (path.startsWith(graph.under)) ask(path.slice(graph.under.length));
  }
}
