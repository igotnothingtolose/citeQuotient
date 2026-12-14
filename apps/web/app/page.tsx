import { Logo, PRODUCT } from '@cq/ui';
import { requireConsentedUser } from '../lib/auth/session';
import { signOut } from './(auth)/actions';

/**
 * The signed-in home page. Signed-out visitors are sent to sign-in by the proxy, and people who
 * have not agreed to the current terms go to the consent page first.
 */
export default async function HomePage() {
  const user = await requireConsentedUser('/');
  return (
    <main className="holding">
      <div className="brand">
        <Logo size={26} />
        <span>{PRODUCT.name}</span>
      </div>
      <h1>You are signed in</h1>
      <p>
        Signed in as <b>{user.name ? `${user.name} (${user.email})` : user.email}</b>.
      </p>
      <form action={signOut}>
        <button type="submit" className="btn">
          Sign out
        </button>
      </form>
    </main>
  );
}
