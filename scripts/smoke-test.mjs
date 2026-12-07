// CareNest end-to-end smoke test against the real Supabase project.
//
//   node scripts/smoke-test.mjs
//
// It signs up a brand-new test agency (admin), a caregiver and a patient, runs the main
// day-to-day flows as each of them, and checks the security rules. Every run uses new
// "smoketest+<run>-...@example.com" accounts in their own agency, so it never touches real data.
// Needs "Confirm email" OFF in Supabase (Authentication -> Providers -> Email).
// Cleanup SQL is printed at the end.

import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

// ---------- Setup ----------

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const URL_ = env.VITE_SUPABASE_URL;
const KEY = env.VITE_SUPABASE_PUBLISHABLE_KEY;
const client = () => createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const run = Date.now().toString(36);
const email = (who) => `smoketest+${run}-${who}@example.com`;
const PASSWORD = 'Smoke-test-2026!';

let passed = 0;
let failed = 0;
const failures = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failed++;
    failures.push(`${name}: ${e.message}`);
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}
function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}
/** Throws on Supabase errors, returns data. */
function must({ data, error }, what = 'query') {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}
async function notificationsOf(c) {
  return must(await c.from('notifications').select('*').order('created_at', { ascending: false }), 'notifications');
}

const admin = client();
const carer = client();
const family = client();
const ids = {};

console.log(`\nCareNest smoke test, run ${run}\n`);

// ---------- 1. Accounts ----------
console.log('1. Accounts and sign-up');

await step('Agency admin signs up and gets an agency code', async () => {
  const d = must(
    await admin.auth.signUp({
      email: email('admin'),
      password: PASSWORD,
      options: {
        data: { role: 'admin', agency_name: `Smoke Test Care ${run}`, registration_number: '12345678', phone: '020 7946 0000', address: '1 Test Street, London', postcode: 'N1 1AA' },
      },
    }),
    'signUp',
  );
  ok(d.session, 'No session after sign-up. Is "Confirm email" switched off?');
  const p = must(await admin.from('profiles').select('*, agency:agencies(code, name)').single(), 'profile');
  ok(p.role === 'admin', `role is ${p.role}`);
  ok(/^[A-Z0-9]{8}$/.test(p.agency.code), `bad code ${p.agency.code}`);
  ids.adminId = p.id;
  ids.agencyId = p.agency_id;
  ids.code = p.agency.code;
});

await step('Admin adds a caregiver and a patient (no logins yet)', async () => {
  const cg = must(
    await admin.from('caregivers').insert({ agency_id: ids.agencyId, first_name: 'Amira', last_name: 'Khan', email: email('carer'), phone: '07700 900001', region: 'North London', max_hours_per_week: 40 }).select().single(),
    'insert caregiver',
  );
  const pt = must(
    await admin.from('patients').insert({
      agency_id: ids.agencyId, first_name: 'Margaret', last_name: 'Ellis', email: email('family'), phone: '020 7946 0001',
      address: '12 Rose Lane, London', postcode: 'N6 5AB', care_plan: 'comprehensive', hourly_rate: 28.5,
      primary_caregiver_id: cg.id, notes: 'Key safe 1234. Allergic to penicillin.', date_of_birth: '1941-03-02',
    }).select().single(),
    'insert patient',
  );
  ids.caregiverId = cg.id;
  ids.patientId = pt.id;
});

await step('Caregiver signs up with the agency code and is linked (no duplicate)', async () => {
  must(await carer.auth.signUp({ email: email('carer'), password: PASSWORD, options: { data: { role: 'caregiver', first_name: 'Amira', last_name: 'Khan', phone: '07700 900001', agency_code: ids.code } } }), 'signUp');
  const rows = must(await admin.from('caregivers').select('id, user_id').eq('agency_id', ids.agencyId), 'caregivers');
  ok(rows.length === 1, `expected 1 caregiver, got ${rows.length}`);
  ok(rows[0].user_id, 'caregiver record not linked to the login');
});

await step('Patient (family) signs up and is linked', async () => {
  must(await family.auth.signUp({ email: email('family'), password: PASSWORD, options: { data: { role: 'patient', first_name: 'Margaret', last_name: 'Ellis', phone: '020 7946 0001', agency_code: ids.code, date_of_birth: '1941-03-02', address: '12 Rose Lane, London', postcode: 'N6 5AB' } } }), 'signUp');
  const rows = must(await admin.from('patients').select('id, user_id').eq('agency_id', ids.agencyId), 'patients');
  ok(rows.length === 1 && rows[0].user_id, 'patient record missing or not linked');
  ids.familyUserId = rows[0].user_id;
});

await step('Wrong agency code is rejected', async () => {
  const bad = client();
  const { error } = await bad.auth.signUp({ email: email('intruder'), password: PASSWORD, options: { data: { role: 'caregiver', first_name: 'X', last_name: 'Y', agency_code: 'ZZZZZZZZ' } } });
  ok(error, 'sign-up with a wrong code was accepted');
});

await step('Admin was notified about both sign-ups', async () => {
  const n = await notificationsOf(admin);
  ok(n.filter((x) => x.type === 'signup').length >= 2, `signup notifications: ${n.filter((x) => x.type === 'signup').length}`);
});

// ---------- 2. Scheduling ----------
console.log('\n2. Scheduling');

const soon = new Date(Date.now() + 10 * 60_000);
const inTwoDays = new Date(Date.now() + 2 * 86_400_000);
inTwoDays.setMinutes(0, 0, 0);

await step('Admin books two visits; caregiver gets ONE grouped notification', async () => {
  const v = must(
    await admin.from('visits').insert([
      { agency_id: ids.agencyId, patient_id: ids.patientId, caregiver_id: ids.caregiverId, start_time: soon.toISOString(), end_time: new Date(soon.getTime() + 3_600_000).toISOString(), tasks: ['Personal care', 'Medication', 'Meal preparation'] },
      { agency_id: ids.agencyId, patient_id: ids.patientId, caregiver_id: ids.caregiverId, start_time: inTwoDays.toISOString(), end_time: new Date(inTwoDays.getTime() + 3_600_000).toISOString(), tasks: ['Personal care'] },
    ]).select(),
    'insert visits',
  );
  ids.visitNow = v.find((x) => new Date(x.start_time).getTime() === soon.getTime())?.id ?? v[0].id;
  ids.visitLater = v.find((x) => x.id !== ids.visitNow).id;
  const n = (await notificationsOf(carer)).filter((x) => x.type === 'visit_assigned');
  ok(n.length === 1, `expected 1 visit_assigned notification, got ${n.length}`);
  ok(n[0].group_count === 2, `group_count ${n[0].group_count}`);
});

await step('Caregiver sees care details but NOT the hourly rate', async () => {
  const mine = must(await carer.rpc('my_patients'), 'my_patients');
  ok(mine.length === 1 && mine[0].notes?.includes('penicillin'), 'patient / care notes missing');
  ok(!('hourly_rate' in mine[0]), 'hourly_rate leaked to caregiver');
  const direct = must(await carer.from('patients').select('hourly_rate'), 'patients');
  ok(direct.length === 0, 'caregiver can read the patients table directly');
});

await step('Caregiver cannot edit a visit directly', async () => {
  const r = must(await carer.from('visits').update({ start_time: new Date().toISOString() }).eq('id', ids.visitNow).select(), 'update');
  ok(r.length === 0, 'caregiver changed a visit time');
});

// ---------- 3. Visit day ----------
console.log('\n3. Visit day (check-in / check-out)');

await step('Caregiver checks in', async () => {
  const v = must(await carer.rpc('check_in_visit', { p_visit_id: ids.visitNow }), 'check_in');
  ok(v.status === 'in_progress' && v.checked_in_at, `status ${v.status}`);
});

await step('Second check-in elsewhere is refused', async () => {
  const { error } = await carer.rpc('check_in_visit', { p_visit_id: ids.visitLater });
  ok(error, 'was allowed to check in to two visits');
});

await step('Check-out needs a proper note', async () => {
  const { error } = await carer.rpc('check_out_visit', { p_visit_id: ids.visitNow, p_tasks_done: [], p_note: 'ok', p_concern: false });
  ok(error, 'short note accepted');
});

await step('Caregiver checks out with a note and raises a concern', async () => {
  const v = must(
    await carer.rpc('check_out_visit', { p_visit_id: ids.visitNow, p_tasks_done: ['Personal care', 'Medication', 'Not a planned task'], p_note: 'Margaret was cheerful. Tablets taken 08:20. Did not want breakfast.', p_concern: true }),
    'check_out',
  );
  ok(v.status === 'completed' && v.checked_out_at, `status ${v.status}`);
  ok(v.tasks_done.length === 2, `tasks_done kept unplanned task: ${v.tasks_done}`);
});

await step('Note author name comes from the profile (cannot be faked)', async () => {
  must(await carer.from('care_notes').insert({ agency_id: ids.agencyId, patient_id: ids.patientId, visit_id: ids.visitNow, author_id: ids.adminId, author_name: 'The Manager', body: 'Extra note: left the heating on low.', is_concern: false }), 'insert note');
  const notes = must(await admin.from('care_notes').select('author_name, body').eq('patient_id', ids.patientId), 'notes');
  ok(notes.every((n) => n.author_name === 'Amira Khan'), `author names: ${notes.map((n) => n.author_name)}`);
});

await step('Admin is told about the concern and can resolve it; caregiver is told', async () => {
  const n = await notificationsOf(admin);
  ok(n.some((x) => x.type === 'concern'), 'no concern notification');
  const c = must(await admin.from('care_notes').select('id').eq('is_concern', true).is('resolved_at', null), 'concerns');
  ok(c.length === 1, `open concerns ${c.length}`);
  must(await admin.from('care_notes').update({ resolved_at: new Date().toISOString(), resolved_by: ids.adminId }).eq('id', c[0].id), 'resolve');
  ok((await notificationsOf(carer)).some((x) => x.type === 'concern_resolved'), 'caregiver not told');
});

await step('Caregiver cannot edit or delete care notes', async () => {
  const u = must(await carer.from('care_notes').update({ body: 'changed' }).eq('patient_id', ids.patientId).select(), 'update');
  const d = must(await carer.from('care_notes').delete().eq('patient_id', ids.patientId).select(), 'delete');
  ok(u.length === 0 && d.length === 0, 'caregiver changed the care record');
});

// ---------- 4. Patient / family ----------
console.log('\n4. Patient and family');

await step('Family sees visits and the normal note, but NOT the concern', async () => {
  const visits = must(await family.from('visits').select('id, status'), 'visits');
  ok(visits.length === 2, `visits ${visits.length}`);
  const notes = must(await family.from('care_notes').select('body, is_concern'), 'notes');
  ok(notes.length === 1 && !notes[0].is_concern, `family saw ${notes.length} notes incl. concern=${notes.some((x) => x.is_concern)}`);
});

await step('Family sees carer names only (no phone)', async () => {
  const c = must(await family.rpc('my_caregivers'), 'my_caregivers');
  ok(c.length === 1 && c[0].first_name === 'Amira' && !('phone' in c[0]), 'unexpected carer data');
  const direct = must(await family.from('caregivers').select('phone'), 'caregivers');
  ok(direct.length === 0, 'family can read caregiver records');
});

await step('Family adds emergency contact; caregiver can see it', async () => {
  must(await family.rpc('update_my_contacts', { p_emergency_contact_name: 'Sarah Ellis', p_emergency_contact_phone: '07700 900123', p_emergency_contact_relation: 'Daughter', p_gp_practice: 'Highgate Group Practice' }), 'update_my_contacts');
  const mine = must(await carer.rpc('my_patients'), 'my_patients');
  ok(mine[0].emergency_contact_phone === '07700 900123', 'caregiver cannot see the emergency contact');
});

await step('Request reaches the office and the answer reaches the family', async () => {
  must(await family.from('care_requests').insert({ agency_id: ids.agencyId, patient_id: ids.patientId, visit_id: ids.visitLater, type: 'cancel_visit', details: 'Hospital appointment that morning.' }), 'insert request');
  const reqs = must(await admin.from('care_requests').select('id, status'), 'requests');
  ok(reqs.length === 1 && reqs[0].status === 'pending', 'admin cannot see the request');
  ok((await notificationsOf(admin)).some((x) => x.type === 'request'), 'admin not notified');
  must(await admin.from('care_requests').update({ status: 'approved', admin_response: 'Done, get well soon.', responded_at: new Date().toISOString(), responded_by: ids.adminId }).eq('id', reqs[0].id), 'approve');
  ok((await notificationsOf(family)).some((x) => x.type === 'request_answered'), 'family not notified');
});

await step('Family cannot approve their own request', async () => {
  must(await family.from('care_requests').insert({ agency_id: ids.agencyId, patient_id: ids.patientId, type: 'other', details: 'Please send a new care folder.' }), 'insert');
  const mine = must(await family.from('care_requests').select('id').eq('status', 'pending'), 'select');
  const r = must(await family.from('care_requests').update({ status: 'approved' }).eq('id', mine[0].id).select(), 'update');
  ok(r.length === 0, 'patient approved their own request');
  must(await family.rpc('withdraw_request', { p_request_id: mine[0].id }), 'withdraw');
});

await step('Compliment goes to the carer, complaint goes to the office', async () => {
  must(await family.from('feedback').insert([
    { agency_id: ids.agencyId, patient_id: ids.patientId, caregiver_id: ids.caregiverId, kind: 'compliment', message: 'Amira is wonderful with Mum.' },
    { agency_id: ids.agencyId, patient_id: ids.patientId, kind: 'complaint', message: 'Carer arrived 40 minutes late on Tuesday.' },
  ]), 'insert feedback');
  ok((await notificationsOf(carer)).some((x) => x.type === 'compliment'), 'carer not told about the compliment');
  ok((await notificationsOf(admin)).filter((x) => x.type === 'feedback').length >= 2, 'admin not told about feedback');
});

// ---------- 5. Changes, cancellations ----------
console.log('\n5. Changes made by the office');

await step('Moving a visit tells the carer and the family', async () => {
  must(await admin.from('visits').update({ start_time: new Date(inTwoDays.getTime() + 3_600_000).toISOString(), end_time: new Date(inTwoDays.getTime() + 7_200_000).toISOString() }).eq('id', ids.visitLater), 'move');
  ok((await notificationsOf(carer)).some((x) => x.type === 'visit_changed'), 'carer not told');
  ok((await notificationsOf(family)).some((x) => x.type === 'visit_changed'), 'family not told');
});

await step('Cancelling a visit tells the carer and the family', async () => {
  must(await admin.from('visits').update({ status: 'cancelled' }).eq('id', ids.visitLater), 'cancel');
  ok((await notificationsOf(carer)).some((x) => x.type === 'visit_cancelled'), 'carer not told');
  ok((await notificationsOf(family)).some((x) => x.type === 'visit_cancelled'), 'family not told');
});

// ---------- 6. Messages ----------
console.log('\n6. Messages');

await step('Caregiver messages the office; office inbox shows it unread', async () => {
  const me = must(await carer.auth.getUser(), 'getUser').user;
  ids.carerUserId = me.id;
  must(await carer.from('messages').insert({ agency_id: ids.agencyId, thread_user_id: me.id, body: 'Running 10 minutes late, traffic on the A1.' }), 'send');
  const threads = must(await admin.rpc('office_threads'), 'office_threads');
  ok(threads.length === 1 && threads[0].unread === 1 && threads[0].name === 'Amira Khan', JSON.stringify(threads));
  ok((await notificationsOf(admin)).some((x) => x.type === 'message'), 'admin not notified');
});

await step('Office reads and replies; read receipt and notification work', async () => {
  must(await admin.rpc('mark_thread_read', { p_thread_user_id: ids.carerUserId }), 'mark read');
  const m = must(await carer.from('messages').select('read_at').eq('from_office', false), 'messages');
  ok(m[0].read_at, 'not marked as seen');
  must(await admin.from('messages').insert({ agency_id: ids.agencyId, thread_user_id: ids.carerUserId, body: "Thanks, I'll let Margaret know." }), 'reply');
  const reply = must(await carer.from('messages').select('from_office, sender_name').eq('from_office', true), 'reply');
  ok(reply.length === 1 && reply[0].sender_name.length > 0, 'reply missing');
  ok((await notificationsOf(carer)).some((x) => x.type === 'message'), 'carer not notified');
});

await step('Messages cannot be faked or read by others', async () => {
  // Caregiver pretends to be the office
  must(await carer.from('messages').insert({ agency_id: ids.agencyId, thread_user_id: ids.carerUserId, body: 'fake', from_office: true, sender_name: 'Office' }), 'insert');
  const last = must(await admin.from('messages').select('from_office, sender_name').eq('body', 'fake').single(), 'select');
  ok(last.from_office === false && last.sender_name === 'Amira Khan', 'sender details were faked');
  const famView = must(await family.from('messages').select('id').eq('thread_user_id', ids.carerUserId), 'family read');
  ok(famView.length === 0, "family can read the carer's messages");
  const { error } = await family.from('messages').insert({ agency_id: ids.agencyId, thread_user_id: ids.carerUserId, body: 'hello' });
  ok(error, "family could write into the carer's conversation");
});

// ---------- 7. Billing ----------
console.log('\n7. Billing');

await step('Sent invoice notifies the family with the right total', async () => {
  must(
    await admin.rpc('create_invoice', {
      p_patient_id: ids.patientId, p_period_start: null, p_period_end: null,
      p_issue_date: new Date().toISOString().slice(0, 10), p_due_date: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
      p_status: 'sent', p_notes: null,
      p_lines: [{ visit_id: ids.visitNow, description: 'Care visit', quantity: 1, unit_price: 28.5 }],
    }),
    'create_invoice',
  );
  await sleep(300);
  const n = (await notificationsOf(family)).find((x) => x.type === 'invoice');
  ok(n, 'family not notified');
  ok(n.body.includes('£28.50'), `wrong total in "${n.body}"`);
});

await step('The same visit cannot be billed twice', async () => {
  const { error } = await admin.rpc('create_invoice', {
    p_patient_id: ids.patientId, p_period_start: null, p_period_end: null, p_issue_date: '2026-11-13', p_due_date: '2026-11-27',
    p_status: 'draft', p_notes: null, p_lines: [{ visit_id: ids.visitNow, description: 'Again', quantity: 1, unit_price: 28.5 }],
  });
  ok(error, 'visit billed twice');
});

await step('Family sees sent invoices but never drafts', async () => {
  must(await admin.rpc('create_invoice', { p_patient_id: ids.patientId, p_period_start: null, p_period_end: null, p_issue_date: '2026-11-13', p_due_date: '2026-11-27', p_status: 'draft', p_notes: null, p_lines: [{ description: 'Mileage', quantity: 10, unit_price: 0.45 }] }), 'draft');
  const mine = must(await family.from('invoice_summaries').select('status, total'), 'invoices');
  ok(mine.length === 1 && mine[0].status === 'sent', `family sees ${mine.map((i) => i.status)}`);
});

await step('Payment marks the invoice paid and thanks the family', async () => {
  const inv = must(await admin.from('invoice_summaries').select('id, total').eq('status', 'sent').single(), 'invoice');
  must(await admin.from('payments').insert({ agency_id: ids.agencyId, invoice_id: inv.id, amount: inv.total, paid_on: '2026-11-13', method: 'bank_transfer' }), 'payment');
  const after = must(await admin.from('invoices').select('status').eq('id', inv.id).single(), 'status');
  ok(after.status === 'paid', `status ${after.status}`);
  ok((await notificationsOf(family)).some((x) => x.type === 'payment'), 'family not thanked');
});

// ---------- 8. Isolation ----------
console.log('\n8. Isolation between agencies');

await step('Caregiver and family cannot see the admin-only tables', async () => {
  const a = must(await carer.from('invoices').select('id'), 'invoices');
  const b = must(await carer.from('care_requests').select('id'), 'requests');
  const c = must(await family.from('profiles').select('id'), 'profiles');
  ok(a.length === 0 && b.length === 0, 'caregiver sees billing or requests');
  ok(c.length === 1, `family sees ${c.length} profiles`);
});

await step('Users cannot make themselves admin', async () => {
  // The database either refuses with an error or changes nothing; both are fine.
  await carer.from('profiles').update({ role: 'admin' }).eq('id', ids.carerUserId);
  const p = must(await carer.from('profiles').select('role').single(), 'profile');
  ok(p.role === 'caregiver', `role became ${p.role}`);
});

await step('Notifications: mark all read', async () => {
  must(await family.rpc('mark_notifications_read', { p_ids: null }), 'mark');
  const n = await notificationsOf(family);
  ok(n.every((x) => x.read_at), 'some still unread');
});

// ---------- 9. Access and data export (008) ----------
console.log('\n9. Inactive caregivers and data export (needs 008)');

await step('An inactive caregiver loses access to patients', async () => {
  must(await admin.from('caregivers').update({ status: 'inactive' }).eq('id', ids.caregiverId), 'deactivate');
  const mine = must(await carer.rpc('my_patients'), 'my_patients');
  ok(mine.length === 0, `inactive caregiver sees ${mine.length} patients`);
  must(await admin.from('caregivers').update({ status: 'active' }).eq('id', ids.caregiverId), 'reactivate');
  ok(must(await carer.rpc('my_patients'), 'my_patients').length === 1, 'access not restored');
});

await step('"Download my data" works and leaves out concern notes', async () => {
  const d = must(await family.rpc('export_my_data'), 'export_my_data');
  ok(d.patient_record?.first_name === 'Margaret', 'no patient record in export');
  ok(Array.isArray(d.visits) && d.visits.length === 2, `visits ${d.visits?.length}`);
  ok(d.care_notes.every((n) => !n.is_concern), 'concern notes in the export');
  const c = must(await carer.rpc('export_my_data'), 'carer export');
  ok(c.caregiver_record && c.care_notes_written.length >= 1, 'carer export incomplete');
});

// ---------- 10. One login, several agencies (009) ----------
console.log('\n10. One login, several agencies (needs 009)');

const admin2 = client();
const stranger = client();

await step('A second agency signs up', async () => {
  must(await admin2.auth.signUp({ email: email('admin2'), password: PASSWORD, options: { data: { role: 'admin', agency_name: `Smoke Test Care ${run} B`, postcode: 'E1 6AN' } } }), 'signUp');
  const p = must(await admin2.from('profiles').select('agency_id, agency:agencies(code)').single(), 'profile');
  ids.agency2 = p.agency_id;
  ids.code2 = p.agency.code;
});

await step('Caregiver joins the second agency with its code, same login', async () => {
  const role = must(await carer.rpc('join_agency', { p_code: ids.code2, p_role: 'caregiver' }), 'join_agency');
  ok(role === 'caregiver', `role ${role}`);
  const list = must(await carer.rpc('my_agencies'), 'my_agencies');
  ok(list.length === 2, `agencies ${list.length}`);
  ok(list.find((a) => a.is_current)?.agency_id === ids.agency2, 'not switched to the new agency');
  const n = await notificationsOf(admin2);
  ok(n.some((x) => x.type === 'signup'), 'second agency was not told about the new caregiver');
});

await step('Agencies stay separate: in agency B the carer sees none of agency A', async () => {
  ok(must(await carer.rpc('my_patients'), 'my_patients').length === 0, 'sees agency A patients');
  ok(must(await carer.from('visits').select('id'), 'visits').length === 0, 'sees agency A visits');
  ok(must(await carer.from('messages').select('id'), 'messages').length === 0, 'sees agency A messages');
  ok(must(await admin2.from('caregivers').select('id, agency_id'), 'caregivers').every((c) => c.agency_id === ids.agency2), 'agency B sees agency A records');
});

await step('Messages and notifications follow the agency in use', async () => {
  const me = must(await carer.auth.getUser(), 'user').user;
  must(await admin2.from('messages').insert({ agency_id: ids.agency2, thread_user_id: me.id, body: 'Welcome to agency B' }), 'agency B message');
  ok((await notificationsOf(carer)).some((x) => x.body === 'Welcome to agency B'), 'agency B notification missing while in B');
  must(await carer.rpc('switch_agency', { p_agency_id: ids.agencyId }), 'switch back');
  ok(!(await notificationsOf(carer)).some((x) => x.body === 'Welcome to agency B'), 'agency B notification shown while in A');
  ok(must(await carer.from('messages').select('agency_id'), 'messages').every((m) => m.agency_id === ids.agencyId), 'agency B messages shown in A');
  ok(must(await carer.rpc('my_patients'), 'my_patients').length === 1, 'agency A patients missing after switching back');
});

await step('A patient at one agency can be a caregiver at another', async () => {
  must(await family.rpc('join_agency', { p_code: ids.code2, p_role: 'caregiver' }), 'join');
  const p = must(await family.from('profiles').select('role, agency_id').single(), 'profile');
  ok(p.role === 'caregiver' && p.agency_id === ids.agency2, `now ${p.role}`);
  ok(must(await family.from('patients').select('id'), 'patients').length === 0, 'patient record visible in agency B');
  const back = must(await family.rpc('switch_agency', { p_agency_id: ids.agencyId }), 'switch back');
  ok(back === 'patient', `back as ${back}`);
  ok(must(await family.from('visits').select('id'), 'visits').length === 2, 'patient visits missing after switching back');
});

await step('Joining and switching are checked', async () => {
  ok((await carer.rpc('join_agency', { p_code: ids.code2, p_role: 'patient' })).error, 'joined the same agency twice');
  ok((await carer.rpc('join_agency', { p_code: 'ZZZZZZZZ', p_role: 'caregiver' })).error, 'joined with a wrong code');
  ok((await admin.rpc('join_agency', { p_code: ids.code2, p_role: 'caregiver' })).error, 'an office login joined another agency');
  must(await stranger.auth.signUp({ email: email('stranger'), password: PASSWORD, options: { data: { role: 'caregiver', first_name: 'S', last_name: 'T', agency_code: ids.code2 } } }), 'signUp');
  ok((await stranger.rpc('switch_agency', { p_agency_id: ids.agencyId })).error, 'switched into an agency without belonging to it');
});

await step('An agency adding someone who already has a login links it to them', async () => {
  must(await admin2.from('patients').insert({ agency_id: ids.agency2, first_name: 'Amira', last_name: 'Khan', email: email('carer') }), 'insert');
  // The carer is already a caregiver at agency B, so no second record in the same agency gets linked.
  const rows = must(await admin2.from('patients').select('user_id').eq('email', email('carer')), 'patients');
  ok(rows.length === 1 && rows[0].user_id === null, 'linked a second record in the same agency');
  must(await admin.from('caregivers').insert({ agency_id: ids.agencyId, first_name: 'S', last_name: 'T', email: email('stranger') }), 'insert');
  const list = must(await stranger.rpc('my_agencies'), 'my_agencies');
  ok(list.length === 2, `stranger now has ${list.length} agencies`);
});

// ---------- 11. Agency codes: sign-up, search, adding another agency (010 + 011) ----------
console.log('\n11. Agency codes: sign-up, search, adding another agency (needs 010 and 011)');

await step('Sign-up needs the agency code: choosing an agency without its code is refused', async () => {
  const { error } = await client().auth.signUp({ email: email('nocode'), password: PASSWORD, options: { data: { role: 'caregiver', first_name: 'N', last_name: 'C', agency_id: ids.agency2 } } });
  ok(error, 'signed up without an agency code');
  const picker = client();
  must(await picker.auth.signUp({ email: email('picker'), password: PASSWORD, options: { data: { role: 'caregiver', first_name: 'Pia', last_name: 'Picker', agency_code: ids.code2 } } }), 'signUp with code');
  const p = must(await picker.from('profiles').select('role, agency_id').single(), 'profile');
  ok(p.role === 'caregiver' && p.agency_id === ids.agency2, 'joined the wrong agency');
  ids.picker = picker;
});

await step('Agency search is for signed-in users: by name, branch and postcode, never showing codes', async () => {
  must(await admin2.from('agencies').update({ branch_name: `Branch ${run}` }).eq('id', ids.agency2), 'set branch');
  ok((await client().rpc('search_agencies', { p_query: 'smoke' })).error, 'signed-out visitors can search agencies');
  const me = ids.picker;
  const byName = must(await me.rpc('search_agencies', { p_query: `Smoke Test Care ${run} B` }), 'search name');
  ok(byName.some((a) => a.id === ids.agency2), 'not found by name');
  ok(byName.every((a) => !('code' in a)), 'search results include agency codes');
  const byBranch = must(await me.rpc('search_agencies', { p_query: `branch ${run}` }), 'search branch');
  ok(byBranch.some((a) => a.id === ids.agency2 && a.branch_name === `Branch ${run}`), 'not found by branch');
  const byPostcode = must(await me.rpc('search_agencies', { p_query: 'e16an' }), 'search postcode');
  ok(byPostcode.some((a) => a.id === ids.agency2), 'not found by postcode without the space');
  ok(must(await me.rpc('search_agencies', { p_query: 'a' }), 'short').length === 0, 'one letter returned results');
});

await step('Joining an agency picked from the list without its code, or with the wrong code, is refused', async () => {
  const picker = ids.picker;
  ok((await picker.rpc('join_agency_by_id', { p_agency_id: ids.agencyId, p_code: '', p_role: 'patient' })).error, 'joined without a code');
  ok((await picker.rpc('join_agency_by_id', { p_agency_id: ids.agencyId, p_code: ids.code2, p_role: 'patient' })).error, "joined with another agency's code");
  ok((await picker.rpc('join_agency_core', { p_agency_id: ids.agencyId, p_role: 'patient' })).error, 'the internal join (no code check) can be called directly');
  ok(must(await picker.rpc('my_agencies'), 'my_agencies').length === 1, 'an agency was added anyway');
});

await step("Joining with the agency's own code works; switching back needs no code", async () => {
  const picker = ids.picker;
  const role = must(await picker.rpc('join_agency_by_id', { p_agency_id: ids.agencyId, p_code: ids.code.toLowerCase(), p_role: 'patient' }), 'join with code');
  ok(role === 'patient', `joined as ${role}`);
  ok(must(await picker.rpc('my_agencies'), 'my_agencies').length === 2, 'second agency not added');
  ok(must(await picker.rpc('switch_agency', { p_agency_id: ids.agency2 }), 'switch') === 'caregiver', 'switch back failed');
});

await step('Sign-up with an unknown agency is refused', async () => {
  const { error } = await client().auth.signUp({ email: email('noagency'), password: PASSWORD, options: { data: { role: 'patient', first_name: 'N', last_name: 'A', agency_id: '00000000-0000-0000-0000-000000000000' } } });
  ok(error, 'signed up with an agency that does not exist');
});

// ---------- 12. Events (012) ----------
console.log('\n12. Events: invitations and Going / Can\'t go (needs 012)');

const inDays = (d, h = 10) => { const t = new Date(); t.setDate(t.getDate() + d); t.setHours(h, 0, 0, 0); return t; };
const eventInput = (over) => ({
  p_event_id: null, p_title: 'Safeguarding refresher', p_description: 'Bring your ID badge.', p_location: 'Office training room',
  p_starts_at: inDays(5).toISOString(), p_ends_at: inDays(5, 12).toISOString(), p_audience: 'caregivers', p_capacity: null,
  p_caregiver_ids: [], p_patient_ids: [], ...over,
});
const myEvent = async (c, id) => must(await c.rpc('my_events'), 'my_events').find((e) => e.id === id);

await step('Office creates a caregivers-only event: the carer is invited, the family is not', async () => {
  ids.training = must(await admin.rpc('save_event', eventInput({})), 'save_event');
  ok((await notificationsOf(carer)).some((n) => n.type === 'event' && n.title.includes('Safeguarding refresher')), 'carer got no invitation');
  ok(await myEvent(carer, ids.training), 'carer cannot see the event');
  ok(!(await myEvent(family, ids.training)), 'family can see a caregivers-only event');
});

await step('Only the office can create events, and nobody reads the tables directly', async () => {
  ok((await carer.rpc('save_event', eventInput({ p_title: 'Fake' }))).error, 'a caregiver created an event');
  ok(must(await carer.from('events').select('id'), 'events').length === 0, 'caregiver reads the events table');
  ok(must(await family.from('event_responses').select('id'), 'responses').length === 0, 'patient reads the answers table');
  ok((await carer.rpc('event_people', { p_event_id: ids.training })).error, 'internal event_people can be called');
  ok((await admin.rpc('save_event', eventInput({ p_starts_at: inDays(-1).toISOString(), p_ends_at: inDays(-1, 12).toISOString() }))).error, 'event in the past was created');
});

await step('Carer answers Going: the office is told and sees the answer', async () => {
  ok(must(await carer.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'going' }), 'respond') === 'going', 'answer not saved');
  ok((await myEvent(carer, ids.training)).my_response === 'going', 'my_response not going');
  ok((await notificationsOf(admin)).some((n) => n.type === 'event_response'), 'office not told');
  const ev = must(await admin.from('events').select('event_responses(caregiver_id, response)').eq('id', ids.training).single(), 'admin read');
  ok(ev.event_responses.some((r) => r.caregiver_id === ids.caregiverId && r.response === 'going'), 'office cannot see the answer');
  ok((await family.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'going' })).error, 'uninvited patient answered');
});

await step('Places: when the event is full nobody else can say Going; places cannot go below Going', async () => {
  must(await admin.rpc('save_event', eventInput({ p_event_id: ids.training, p_audience: 'everyone', p_capacity: 1 })), 'make it everyone, 1 place');
  ok((await notificationsOf(family)).some((n) => n.type === 'event'), 'family not invited when the audience changed');
  const fam = await myEvent(family, ids.training);
  ok(fam && fam.going_count === 1 && fam.capacity === 1, 'family does not see the head count');
  ok((await family.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'going' })).error, 'said Going to a full event');
  must(await family.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'not_going' }), "can't go");
  must(await carer.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'not_going' }), 'carer changes answer');
  must(await family.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'going' }), 'place freed up');
  ok((await carer.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'going' })).error, 'carer took a place in a full event');
});

await step('Chosen people: only they are invited, and their answers go when they are removed', async () => {
  ids.coffee = must(await admin.rpc('save_event', eventInput({ p_title: 'Coffee morning', p_audience: 'chosen', p_patient_ids: [ids.patientId] })), 'chosen event');
  ok(await myEvent(family, ids.coffee), 'chosen patient not invited');
  ok(!(await myEvent(carer, ids.coffee)), 'carer invited although not chosen');
  must(await family.rpc('respond_to_event', { p_event_id: ids.coffee, p_response: 'going' }), 'answer');
  must(await admin.rpc('save_event', eventInput({ p_event_id: ids.coffee, p_title: 'Coffee morning', p_audience: 'chosen', p_caregiver_ids: [ids.caregiverId] })), 'swap people');
  ok(!(await myEvent(family, ids.coffee)), 'removed patient still invited');
  const ev = must(await admin.from('events').select('event_responses(id)').eq('id', ids.coffee).single(), 'read');
  ok(ev.event_responses.length === 0, "removed person's answer was kept");
});

await step('Moving or cancelling an event tells people coming; answering a cancelled event is refused', async () => {
  must(await admin.rpc('save_event', eventInput({ p_event_id: ids.training, p_audience: 'everyone', p_capacity: 1, p_location: 'Community hall' })), 'move');
  ok((await notificationsOf(family)).some((n) => n.type === 'event_changed'), 'family (going) not told about the change');
  must(await admin.rpc('cancel_event', { p_event_id: ids.training, p_reason: 'Trainer is ill.' }), 'cancel');
  ok((await notificationsOf(family)).some((n) => n.type === 'event_cancelled' && n.body.includes('Trainer is ill.')), 'family not told about the cancellation');
  ok((await family.rpc('respond_to_event', { p_event_id: ids.training, p_response: 'not_going' })).error, 'answered a cancelled event');
  ok((await admin.rpc('save_event', eventInput({ p_event_id: ids.training }))).error, 'edited a cancelled event');
  ok((await admin2.rpc('cancel_event', { p_event_id: ids.coffee, p_reason: '' })).error, 'another agency cancelled the event');
});

// ---------- 13. Medication chart (013) ----------
console.log('\n13. Medication chart (needs 013)');

const ukNow = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const ukToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());

await step('Office adds medicines; carer and family can see them but not change them', async () => {
  ids.doseTime = ukNow();
  const [daily, prn] = must(await admin.from('medications').insert([
    { agency_id: ids.agencyId, patient_id: ids.patientId, name: 'Metformin', dose: '500 mg, 1 tablet', instructions: 'With food', times: [ids.doseTime], as_needed: false, start_date: ukToday() },
    { agency_id: ids.agencyId, patient_id: ids.patientId, name: 'Paracetamol', dose: '500 mg, 2 tablets', instructions: null, times: [], as_needed: true, start_date: ukToday() },
  ]).select().order('as_needed'), 'insert medications');
  ids.medDaily = daily.id;
  ids.medPrn = prn.id;
  ok(must(await carer.from('medications').select('id'), 'carer read').length === 2, 'carer cannot see the medicines');
  ok(must(await family.from('medications').select('id'), 'family read').length === 2, 'family cannot see the medicines');
  ok((await family.from('medications').insert({ agency_id: ids.agencyId, patient_id: ids.patientId, name: 'X', dose: '1', times: ['09:00'] })).error, 'family added a medicine');
  ok(must(await carer.from('medications').update({ dose: '1000 mg' }).eq('id', ids.medDaily).select(), 'carer update').length === 0, 'carer changed a dose');
});

const ukDay = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(Date.now() + offset * 86_400_000));
const sign = (medicationId, date, time, outcome, reason) =>
  carer.rpc('sign_medication', { p_medication_id: medicationId, p_dose_date: date, p_dose_time: time, p_outcome: outcome, p_reason: reason ?? null });

await step('The carer ticks a dose on the chart; time and name are recorded; family sees it', async () => {
  const start = new Date(Date.now() - 10 * 60_000);
  const v = must(await admin.from('visits').insert({ agency_id: ids.agencyId, patient_id: ids.patientId, caregiver_id: ids.caregiverId, start_time: start.toISOString(), end_time: new Date(start.getTime() + 3_600_000).toISOString(), tasks: ['Medication'] }).select().single(), 'visit');
  ids.medVisit = v.id;
  ok((await sign(ids.medDaily, ukToday(), '03:17', 'given')).error, 'signed a time that is not on the chart');
  ok((await sign(ids.medDaily, ukToday(), ids.doseTime, 'not_given')).error, 'not given without a reason');
  ok((await sign(ids.medDaily, ukDay(1), ids.doseTime, 'given')).error, 'signed a future day');
  const r = must(await sign(ids.medDaily, ukToday(), ids.doseTime, 'given'), 'sign');
  ok(r.outcome === 'given' && r.recorded_by_name === 'Amira Khan' && r.medication_name === 'Metformin', 'record is wrong');
  ok(r.visit_id === v.id, 'the dose was not linked to the visit that day');
  const fam = must(await family.from('medication_records').select('outcome, recorded_by_name'), 'family read');
  ok(fam.length === 1 && fam[0].outcome === 'given', 'family cannot see the signed dose');
});

await step('Carer can correct their own tick; a refusal reaches the office', async () => {
  must(await sign(ids.medDaily, ukToday(), ids.doseTime, 'refused', 'Said she felt sick'), 'correct');
  const recs = must(await admin.from('medication_records').select('outcome, reason').eq('medication_id', ids.medDaily), 'office read');
  ok(recs.length === 1 && recs[0].outcome === 'refused', 'correction made a second record');
  ok((await notificationsOf(admin)).some((n) => n.type === 'medication' && n.body.includes('Said she felt sick')), 'office not told about the refusal');
});

await step('A forgotten dose can be ticked up to 2 days late, not 3', async () => {
  const old = must(await admin.from('medications').insert({ agency_id: ids.agencyId, patient_id: ids.patientId, name: 'Amlodipine', dose: '5 mg', times: ['08:00'], as_needed: false, start_date: ukDay(-6) }).select().single(), 'older medicine');
  ids.medOld = old.id;
  const late = must(await sign(old.id, ukDay(-2), '08:00', 'given'), 'tick 2 days late');
  ok(late.dose_date === ukDay(-2), 'late tick saved on the wrong day');
  ok((await sign(old.id, ukDay(-3), '08:00', 'given')).error, 'ticked 3 days late');
  ok(must(await family.from('medication_records').select('id').eq('medication_id', old.id), 'family read late').length === 1, 'family cannot see the late tick');
});

await step('Records cannot be written or changed directly', async () => {
  const fake = { agency_id: ids.agencyId, patient_id: ids.patientId, medication_id: ids.medDaily, medication_name: 'Metformin', dose: '500 mg', dose_date: ukToday(), dose_time: '01:00', outcome: 'given', recorded_by_name: 'Nurse' };
  ok((await carer.from('medication_records').insert(fake)).error, 'carer inserted a record directly');
  ok((await family.from('medication_records').insert(fake)).error, 'family inserted a record');
  ok((await family.rpc('sign_medication', { p_medication_id: ids.medDaily, p_dose_date: ukToday(), p_dose_time: ids.doseTime, p_outcome: 'given' })).error, 'family signed a dose');
  ok(must(await admin.from('medication_records').update({ outcome: 'given' }).eq('medication_id', ids.medDaily).select(), 'office update').length === 0, 'records can be edited');
});

await step('"When needed" doses need a reason and can only be Given', async () => {
  ok((await sign(ids.medPrn, ukToday(), null, 'given')).error, 'PRN without a reason');
  ok((await sign(ids.medPrn, ukToday(), null, 'refused', 'no')).error, 'PRN refused');
  const r = must(await sign(ids.medPrn, ukToday(), null, 'given', 'Pain in left knee'), 'PRN');
  ok(r.dose_time === null && r.outcome === 'given', 'PRN record wrong');
});

await step('A signed medicine cannot be deleted, only stopped; stopped medicines cannot be signed', async () => {
  ok(must(await admin.from('medications').delete().eq('id', ids.medPrn).select(), 'delete').length === 0, 'deleted a medicine with signed doses');
  // A medicine stopped in the past is no longer on today's chart.
  must(await admin.from('medications').update({ status: 'stopped', start_date: '2026-01-01', end_date: '2026-01-02' }).eq('id', ids.medPrn), 'stop');
  ok((await sign(ids.medPrn, ukToday(), null, 'given', 'Pain again')).error, 'signed a stopped medicine');
});

// ---------- Summary ----------
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) console.log('\nFailures:\n - ' + failures.join('\n - '));
console.log(`
Test agency: "Smoke Test Care ${run}" (code ${ids.code ?? '?'}). To remove ALL smoke-test data later, run in the SQL Editor:
  delete from public.agencies where name like 'Smoke Test Care %';
  delete from auth.users where email like 'smoketest+%@example.com';
`);
process.exit(failed ? 1 : 0);
