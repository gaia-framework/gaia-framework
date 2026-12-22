export function providerSetupIssue(error: unknown) {
  if (!error || typeof error !== 'object' || !('status' in error) || !('code' in error)) return;
  if (error.status !== 400 && error.status !== 403) return;

  switch (error.code) {
    case 'desk_google_people_disabled':
      return 'Ask your GAIA administrator to enable the People API in Google Cloud, then try again.';
    case 'desk_google_docs_disabled':
      return 'Ask your GAIA administrator to enable the Google Docs API in Google Cloud, then try again.';
    case 'desk_onedrive_license_required':
      return 'Choose a Microsoft account with OneDrive access or ask your administrator for a SharePoint Online license.';
  }
}
