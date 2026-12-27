/** The prototype's sign-up steps, for somebody's first workspace. Paying is part of the Plan step. */
export function SignUpSteps({ paying = false }: { paying?: boolean }) {
  return (
    <div className="steps">
      <span className="done">
        <i>✓</i>Account
      </span>
      <span className="done">
        <i>✓</i>Workspace
      </span>
      {paying ? (
        <span className="done">
          <i>✓</i>Plan
        </span>
      ) : (
        <span className="on" aria-current="step">
          <i>3</i>Plan
        </span>
      )}
      <span>
        <i>4</i>First audit
      </span>
    </div>
  );
}
