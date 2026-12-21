import type { DeskInput, DeskEntry } from '../../../domain/models/Desk.js';
import { changed, DeskHttp, graph, people, fingerprint, requireVersion, segment, unsupported } from './DeskHttp.js';

interface GooglePerson {
  resourceName: string;
  metadata?: { sources: { type: string; etag: string; id: string }[] };
  names?: { displayName: string }[];
  emailAddresses?: { value: string }[];
  phoneNumbers?: { value: string }[];
}

interface OutlookContact {
  id: string;
  displayName: string;
  changeKey: string;
  emailAddresses?: { address: string }[];
  mobilePhone?: string;
}

function additional(addresses: (string | undefined)[] | undefined) {
  const values = addresses?.slice(1).filter((value): value is string => !!value);

  return values?.length ? values : undefined;
}

const fields = 'names,emailAddresses,phoneNumbers,metadata';

function googleEntry(person: GooglePerson): DeskEntry {
  const email = person.emailAddresses?.[0]?.value;
  const phone = person.phoneNumbers?.[0]?.value;

  return {
    id: person.resourceName.replace(/^people\//, ''),
    kind: 'contact',
    title: person.names?.[0]?.displayName || email || 'Unnamed contact',
    email,
    otherEmails: additional(person.emailAddresses?.map(row => row.value)),
    phone,
    detail: [email, phone].filter(Boolean).join(' · '),
    version: fingerprint(person.metadata?.sources?.find(source => source.type === 'CONTACT')?.etag ?? person),
  };
}

export async function readContact(http: DeskHttp, google: boolean, id: string): Promise<DeskEntry> {
  if (google) {
    const person = await http.json<GooglePerson>(people + '/' + segment(id) + '?personFields=' + fields);

    return googleEntry(person);
  }

  const contact = await http.json<OutlookContact>(graph + '/contacts/' + segment(id)
    + '?$select=id,displayName,changeKey,emailAddresses,mobilePhone');

  return {
    id: contact.id, title: contact.displayName, version: contact.changeKey,
    otherEmails: additional(contact.emailAddresses?.map(row => row.address)),
    email: contact.emailAddresses?.[0]?.address, detail: contact.mobilePhone ?? '',
  };
}

export async function findPeople(http: DeskHttp, google: boolean, query: string) {
  if (!google) {
    const filter = query ? '&$filter=' + encodeURIComponent("startswith(displayName,'" + query.replaceAll("'", "''") + "')") : '';
    const result = await http.json<{ value: OutlookContact[]; '@odata.nextLink'?: string }>(
      graph + '/contacts?$top=25&$select=id,displayName,changeKey,emailAddresses,mobilePhone' + filter,
    );

    return {
      partial: !!result['@odata.nextLink'],
      entries: result.value.map(person => ({
        id: person.id,
        kind: 'contact',
        title: person.displayName || 'Unnamed contact',
        detail: [person.emailAddresses?.[0]?.address, person.mobilePhone].filter(Boolean).join(' · '),
        phone: person.mobilePhone,
        otherEmails: additional(person.emailAddresses?.map(row => row.address)),
        email: person.emailAddresses?.[0]?.address,
        version: person.changeKey,
      })),
    };
  }

  if (!query) {
    const result = await http.json<{ connections?: GooglePerson[]; nextPageToken?: string }>(
      people + '/me/connections?pageSize=25&personFields=' + fields,
    );

    return { entries: (result.connections ?? []).map(googleEntry), partial: !!result.nextPageToken };
  }

  const url = people + ':searchContacts?readMask=' + fields + '&pageSize=25&query=';
  await http.json(url);
  const matches = await http.json<{ results?: { person: GooglePerson }[] }>(url + encodeURIComponent(query));

  return { entries: (matches.results ?? []).map(row => googleEntry(row.person)), partial: matches.results?.length === 25 };
}

async function existing(http: DeskHttp, input: DeskInput) {
  if (input.provider !== 'google') unsupported('Edit existing Outlook contacts in Outlook to preserve concurrent changes.');
  const person = await http.json<GooglePerson>(people + '/' + segment(input.resourceId) + '?personFields=' + fields);
  const current = googleEntry(person);
  if (current.id !== input.resourceId) changed();
  requireVersion(input.version, current.version!);
  if (!person.metadata?.sources?.some(source => source.type === 'CONTACT' && source.etag))
    unsupported('Select a contact with a current Google revision.');
  if ((person.emailAddresses?.length ?? 0) > 1 || (person.phoneNumbers?.length ?? 0) > 1)
    unsupported('Open this contact in Google to preserve all of its phone numbers and addresses.');

  return person;
}

export async function contactPreview(http: DeskHttp, input: DeskInput) {
  if (!input.resourceId) return ['Create a new contact'];
  const original = googleEntry(await existing(http, input));

  return ['Current contact: ' + original.title + ' · ' + original.detail, 'Replace the name and supplied fields. Omitted fields stay unchanged.'];
}

export async function applyContact(http: DeskHttp, input: DeskInput, authorize: () => Promise<void>) {
  const emails = input.email ? [input.email, ...(input.otherEmails ?? [])] : [];
  if (input.provider === 'microsoft') {
    if (input.resourceId) unsupported('Open this contact in Outlook.');
    await authorize();
    await http.json(graph + '/contacts', 'POST', {
      givenName: input.title, displayName: input.title,
      mobilePhone: input.phone,
      emailAddresses: emails.map(address => ({ address })),
    });
  } else {
    const before = input.resourceId ? await existing(http, input) : undefined;
    const data = {
      names: [{ unstructuredName: input.title }],
      ...(input.email ? { emailAddresses: emails.map(value => ({ value })) } : {}),
      ...(input.phone ? { phoneNumbers: [{ value: input.phone }] } : {}),
    };
    const url = before
      ? people + '/' + segment(input.resourceId) + ':updateContact?updatePersonFields=' + Object.keys(data).join(',')
      : people + ':createContact';

    await authorize();
    await http.json(url, before ? 'PATCH' : 'POST', { ...data, metadata: before?.metadata });
  }

  return input.resourceId ? 'Contact updated' : 'Contact created';
}
