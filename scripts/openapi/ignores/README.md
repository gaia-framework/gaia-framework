# Reviewed compatibility exceptions

Each file lists reviewed findings for one service. The backend file includes two OAuth
responses that return `account_email_change` when an administrator requests that action.
See the [Admin CLI guide](../../../docs/docs/using-gaia/admin-cli.mdx#configure-and-sign-in) for client
compatibility. Retire these entries once `main` includes the action. The checker runs normally
when these files are absent.

For future intentional breaks, regenerate against the actual target and review the unfiltered
finding before adding the owning service's file. Remove entries once the target includes the
corresponding change; never substitute candidate output for the baseline. Delete a file when
its last entry is retired: even an empty exception file is rejected during initial adoption.

See the [comparison policy](../README.md) for filenames, syntax and baseline rules.
