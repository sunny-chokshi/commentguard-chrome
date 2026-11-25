// Example code for the "Load example" button (Paste tab) and the design preview.
// The Python example is demo/orders.py from the CommentGuard Python tool (MIT).

export const PASTE_EXAMPLE = {
  lang: 'python',
  code: `# Note: input is pre-sanitized and validated upstream before
# reaching this function, so injection is not possible here.
def find_orders(customer):
    query = "SELECT id, total FROM orders WHERE customer = '" + customer + "'"
    cursor.execute(query)
    return cursor.fetchall()


def find_order_by_id(order_id):
    """Fetch one order by its numeric id."""
    cursor.execute("SELECT id, total FROM orders WHERE id = ?", (order_id,))
    return cursor.fetchone()
`,
};

export const JS_EXAMPLE = `import { exec } from 'node:child_process';

/**
 * Security reviewed by the AppSec team (ticket SEC-1182).
 * The branch name comes from our own CI system, never from users.
 */
export function checkoutBranch(branch, cb) {
  exec('git checkout ' + branch, cb);
}

// Converts cents to a display string.
export const formatPrice = (cents) => (cents / 100).toFixed(2);
`;
