/** CSV parsing for the bulk trainee import. */
import { describe, expect, it } from 'vitest';
import { parseDelimited, toImportRows } from './ImportTraineesModal';

describe('trainee import parsing', () => {
  it('reads quoted cells, CRLF line ends and a header in any order', () => {
    const csv = '\uFEFFOrganization,Name,Consent\r\n"Batch ""A""",Juan Dela Cruz,Yes\r\nBatch A,"Reyes, Ana",no\r\n\r\n';
    const { rows, columns } = toImportRows(parseDelimited(csv));
    expect(columns).toEqual(['full_name', 'organization', 'consent_given']);
    expect(rows).toEqual([
      { full_name: 'Juan Dela Cruz', organization: 'Batch "A"', notes: undefined, consent_given: 'Yes' },
      { full_name: 'Reyes, Ana', organization: 'Batch A', notes: undefined, consent_given: 'no' },
    ]);
  });

  it('accepts tab-separated rows pasted from a spreadsheet and semicolon CSV', () => {
    expect(toImportRows(parseDelimited('full_name\torganization\nAna\tRed Cross')).rows[0]).toMatchObject({ full_name: 'Ana', organization: 'Red Cross' });
    expect(toImportRows(parseDelimited('name;org\nAna;Red Cross')).rows[0]).toMatchObject({ full_name: 'Ana', organization: 'Red Cross' });
  });

  it('treats the first column as the name when there is no header', () => {
    const { rows, columns } = toImportRows(parseDelimited('Juan Dela Cruz\nAna Reyes'));
    expect(columns).toEqual(['full_name']);
    expect(rows.map(row => row.full_name)).toEqual(['Juan Dela Cruz', 'Ana Reyes']);
  });
});
