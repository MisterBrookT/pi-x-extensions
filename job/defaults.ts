/** Limits for the job guards. Every field can be overridden through `JobOptions.limits`. */
export interface JobLimits {
	/** A job whose process tree uses more memory (RSS, GB) than this warns its session once. */
	warnGB: number;
	/** A job whose process tree uses more memory (RSS, GB) than this is killed. */
	killGB: number;
	/** Seconds between memory reads of a running job. */
	everySeconds: number;
	/** A job whose process tree has more processes than this is killed (warned at 80%). */
	maxProcs: number;
	/** Heavy commands (installs, test suites, browser runs) allowed at once across the machine. */
	heavySlots: number;
}

export const JOB_DEFAULTS: JobLimits = { warnGB: 4, killGB: 8, everySeconds: 10, maxProcs: 64, heavySlots: 2 };
