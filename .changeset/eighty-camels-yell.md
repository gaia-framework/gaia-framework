---
"@gaia-framework/backend-core": patch
---

Honor `enabled=false` when listing connected-device rules and `hasMedia=false` when listing device or fleet events. Events without a payload, with empty media lists or with unrelated text mentioning media fields are included in the no-media results. Omit the filter to retrieve both groups.
