import { Logo, PRODUCT } from '@cq/ui';

/** Holding page until the first screens arrive; it proves the deployment, fonts and tokens work. */
export default function HomePage() {
  return (
    <main className="holding">
      <div className="brand">
        <Logo size={26} />
        <span>{PRODUCT.name}</span>
      </div>
      <h1>Phase 1 is being built</h1>
      <p>
        This deployment checks the foundations: hosting, error monitoring and configuration. The screens
        arrive in later steps.
      </p>
    </main>
  );
}
