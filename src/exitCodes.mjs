// The exit codes of every 2to2 command. They are part of the command line's contract: scripts branch on them, so a
// code keeps its meaning from one version to the next and a new meaning gets a new number.

export const EXIT = Object.freeze({
  /** The command did what it was asked. */
  OK: 0,
  /** Anything that is none of the below: the portal refused, a session ended on its own, an unexpected failure. */
  ERROR: 1,
  /** The command line itself is wrong: an unknown command, provider, action or option, or a missing argument. */
  USAGE: 2,
  /** This machine lacks something the command needs (Claude Code is not installed or not signed in). */
  REQUIREMENTS: 3,
  /** The connection code cannot be read, or the portal refuses it when the session starts (later refusals are 1). */
  CONNECTION_CODE: 4,
  /** The portal needs a newer 2to2 than this one. */
  INCOMPATIBLE: 5,
  /** The person stopped the command: Ctrl+C, or the terminal window closed. */
  STOPPED: 130,
});

/** The codes as the help text lists them. */
export const EXIT_CODE_SUMMARY = [
  [EXIT.OK, 'success'],
  [EXIT.ERROR, 'error'],
  [EXIT.USAGE, 'wrong usage'],
  [EXIT.REQUIREMENTS, 'something this machine needs is missing'],
  [EXIT.CONNECTION_CODE, 'connection code unreadable or rejected'],
  [EXIT.INCOMPATIBLE, 'this 2to2 is too old for the portal'],
  [EXIT.STOPPED, 'stopped by the user'],
];
