# Reviewed compatibility exceptions

Each file lists reviewed findings for one service. The backend file includes two OAuth
responses that return `account_email_change` when an administrator requests that action.
See the [Admin CLI guide](../../../docs/docs/using-gaia/admin-cli.mdx#configure-and-sign-in) for client
compatibility. Retire these entries once `main` includes the action. The checker runs normally
when these files are absent.

The 1.7.0 model catalog adds optional image and video capability fields to the
existing `image` and `video` variants in both response formats. The checker
reports the changed branches as added `oneOf` alternatives. Compared with 1.6.0,
the model type discriminators, required fields, and existing field schemas are
identical. Clients that validate responses against the closed 1.6.0 schemas
can use the 1.7.0 contract to accept the new capabilities. Retire these two
entries after 1.7.0 reaches `main`.

For future intentional breaks, regenerate against the actual target and review the unfiltered
finding before adding the owning service's file. Remove entries once the target includes the
corresponding change; never substitute candidate output for the baseline. Delete a file when
its last entry is retired: even an empty exception file is rejected during initial adoption.

See the [comparison policy](../README.md) for filenames, syntax and baseline rules.
