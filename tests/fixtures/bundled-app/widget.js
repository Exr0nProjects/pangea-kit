// A self-contained function a Worker ships into its page as text (like lib/inline-title.js). The inner named arrow is what keepNames wraps in __name().
export function widget(root) {
  const label = (n) => 'clicked ' + n;
  const b = root.ownerDocument.createElement('button');
  b.id = 'w'; b.textContent = 'press';
  let n = 0;
  b.onclick = () => { n++; b.textContent = label(n); };
  root.appendChild(b);
}
