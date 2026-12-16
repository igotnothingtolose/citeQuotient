import { brandedAliasOf, type AliasRule } from '@cq/core';
import { Icon } from '../../../../../shell/icons';

/**
 * What the prompt dialogs say as you type (F2-03): which of the client's names makes the prompt
 * branded, or that it counts toward the headline numbers. The server works it out again on save.
 */
export function BrandedNote({
  text,
  aliases,
  clientName,
}: {
  text: string;
  aliases: readonly AliasRule[];
  clientName: string;
}) {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const alias = brandedAliasOf(trimmed, aliases);
  if (alias === null)
    return (
      <p className="small muted mb16">
        <Icon name="check" size={14} /> Non-branded: counts toward the headline metrics.
      </p>
    );
  return (
    <div className="banner info">
      <Icon name="info" />
      <div className="t">
        Contains “{alias}”, an alias of {clientName}, so this prompt is <b>branded</b>. It’s tracked in the
        branded panel and kept out of the headline metrics.
      </div>
    </div>
  );
}
