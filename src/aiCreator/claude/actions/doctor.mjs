// `2to2 ai-creator claude doctor`: only what this provider needs — Claude Code installed, its version, its sign-in.

import { EXIT } from '../../../exitCodes.mjs';
import { formatItems, notReadyLine, READY_LINE } from '../../../shared/report.mjs';
import { claudeCodeReport } from '../check.mjs';

/** Prints the check; 0 when Claude Code is ready, 3 when something is missing. */
export function doctor({ values }, { io, runProcess, platform }) {
  const report = claudeCodeReport({ claudePath: values.claude, runProcess, platform });
  const footer = report.ready ? READY_LINE : notReadyLine('2to2 ai-creator claude doctor');
  io.out([report.title, ...formatItems(report.items), '', footer].join('\n'));
  return report.ready ? EXIT.OK : EXIT.REQUIREMENTS;
}
