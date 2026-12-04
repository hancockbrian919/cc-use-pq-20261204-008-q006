import { DatabaseSync } from 'node:sqlite';
import { schema } from './schema.mjs';
import { seedStaff, addRoom, admit, enroll } from '../identity/roster.mjs';
import { bindCredential, recoveryCancel, recoveryConfirm, recoveryProof, recoveryStart } from '../identity/credentials.mjs';
import { closeRoom, disableSeat, removeMember, suspendPerson } from '../identity/status.mjs';
import { startChallenge, proveChallenge, witnessChallenge, cancelChallenge } from '../ceremony/challenges.mjs';
import { endSession, exitSession, sweepSeats } from '../ceremony/sessions.mjs';
import { decideDeclaration, recordDeclaration } from '../work/declarations.mjs';
import { issueCertificate, receiptCertificate, revokeCertificate } from '../work/certificates.mjs';
import { declarationProof, lookupMaterial, receiptView, personView, roomView, studentView, verifyView } from '../review/status.mjs';
import { audit, origin, timeline, traceBody } from '../review/audit.mjs';
import { canonical, code, expect, fields, hash, random, text, utc } from '../trust/values.mjs';
import { proposeExhibit, openExhibit, closeExhibit, exhibitCheckin, exhibitView } from '../work/exhibits.mjs';
import { editionView, issueEdition } from '../review/status-edition.mjs';
import { identityImpact, reviewInbox, reviewRevision } from '../review/operations.mjs';
import { certificateChain, inspectRecovery, seatHistory } from '../review/custody.mjs';
import { decideSeatCheck, recordSeatCheck, seatRepairView } from '../ceremony/maintenance.mjs';
import { makeKey } from '../trust/signatures.mjs';
import {
  approveSuccession, cancelSuccession, issuerStatusView,
  proposeSuccession, retireIssuer, seedRootIssuer, successionView,
} from '../identity/issuers.mjs';

const actions = new Map([
  ['room', addRoom], ['person', enroll], ['admit', admit], ['remove-member', removeMember], ['bind', bindCredential],
  ['suspend', suspendPerson], ['recovery-start', recoveryStart], ['recovery-proof', recoveryProof],
  ['recovery-confirm', recoveryConfirm], ['recovery-cancel', recoveryCancel], ['disable-seat', disableSeat], ['close-room', closeRoom],
  ['challenge', startChallenge], ['prove', proveChallenge], ['witness', witnessChallenge], ['cancel-challenge', cancelChallenge],
  ['seat-check', recordSeatCheck], ['review-seat-check', decideSeatCheck],
  ['exit', exitSession], ['end', endSession], ['sweep', sweepSeats], ['declare', recordDeclaration], ['review', decideDeclaration], ['issue', issueCertificate],
  ['receipt', receiptCertificate], ['revoke', revokeCertificate],
  ['exhibit', proposeExhibit], ['approve-exhibit', openExhibit], ['close-exhibit', closeExhibit],
  ['exhibit-checkin', exhibitCheckin], ['status-edition', issueEdition],
  ['succession-start', proposeSuccession], ['succession-approve', approveSuccession],
  ['succession-cancel', cancelSuccession], ['retire-issuer', retireIssuer],
]);
const views = new Map([
  ['seat-checks', seatRepairView], ['seat-history', seatHistory], ['certificate-chain', certificateChain], ['recovery-case', inspectRecovery],
  ['room', roomView], ['person', personView], ['declaration-proof', declarationProof], ['verify', verifyView],
  ['exhibit', exhibitView], ['edition', editionView], ['review-inbox', reviewInbox],
  ['impact', identityImpact], ['revisions', reviewRevision], ['receipts', receiptView], ['my-declarations', studentView], ['material-index', lookupMaterial], ['audit', audit], ['timeline', timeline],
  ['succession', successionView], ['issuer-status', issuerStatusView],
]);

export class Desk {
  constructor(path) {
    this.conn = new DatabaseSync(path);
    try {
      this.conn.exec('PRAGMA busy_timeout=7000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
      this.conn.exec(schema);
    } catch (error) {
      this.conn.close();
      throw error;
    }
  }

  close() { this.conn.close(); }
  get(sql, ...args) { return this.conn.prepare(sql).get(...args); }
  all(sql, ...args) { return this.conn.prepare(sql).all(...args); }
  iterate(sql, ...args) { return this.conn.prepare(sql).iterate(...args); }
  run(sql, ...args) { return this.conn.prepare(sql).run(...args); }

  transaction(write, work) {
    this.conn.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = work();
      this.conn.exec('COMMIT');
      return result;
    } catch (error) {
      this.conn.exec('ROLLBACK');
      throw error;
    }
  }

  initialize(actor, at, id, raw) {
    fields(raw, ['site', 'staff']);
    return this.submit(actor, at, id, { kind: 'initialize', ...raw });
  }

  submit(actorValue, atValue, idValue, raw) {
    const actor = code(actorValue);
    const id = code(idValue);
    const at = utc(atValue);
    expect(raw && Object.getPrototypeOf(raw) === Object.prototype, 'operation', '需要 JSON 办理材料');
    const kind = code(raw.kind);
    const payload = hash(raw);
    return this.transaction(true, () => {
      const prior = this.get('SELECT * FROM events WHERE request=?', id);
      if (prior) {
        expect(prior.actor === actor && prior.payload === payload, 'request_used', '请求号已用于另一办理材料或身份');
        return { seq: prior.seq, hash: prior.hash, duplicate: true, result: JSON.parse(prior.result) };
      }
      const settings = this.get('SELECT site,clock FROM settings');
      let result;
      if (kind === 'initialize') {
        expect(!settings, 'initialized', '台账已经初始化');
        result = this.bootstrap(actor, at, raw);
      } else {
        expect(settings && at >= settings.clock, 'ledger_time', '未初始化或办理时钟回退');
        const action = actions.get(kind);
        expect(action, 'operation', '没有此办理事项');
        result = action(this, { actor, at, id, site: settings.site }, raw);
        this.run('UPDATE settings SET clock=? WHERE singleton=1', at);
      }
      const former = this.get('SELECT seq,hash FROM events ORDER BY seq DESC LIMIT 1');
      const row = { seq: (former?.seq ?? 0) + 1, request: id, actor, at,
        kind, payload, result: canonical(result), previous: former?.hash ?? origin };
      const digest = hash(traceBody(row));
      this.run('INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)',
        row.seq, row.request, row.actor, row.at, row.kind, row.payload, row.result, row.previous, digest);
      return { seq: row.seq, hash: digest, duplicate: false, result };
    });
  }

  bootstrap(actor, at, raw) {
    fields(raw, ['kind', 'site', 'staff']);
    const site = text(raw.site, 96);
    seedStaff(this, raw.staff);
    expect(this.get('SELECT role FROM staff WHERE id=?', actor)?.role === 'admin', 'bootstrap_role', '须由初始化管理员开启台账');
    const key = makeKey();
    this.run('INSERT INTO settings VALUES(1,?,?,?,?,?)', site, at, random(), key.privateKey, key.publicKey);
    seedRootIssuer(this, at, key);
    return { site, publicKey: key.publicKey, issuer: 'issuer-1', issuerGeneration: 1 };
  }

  query(actorValue, atValue, raw) {
    const actor = code(actorValue);
    const at = utc(atValue);
    fields(raw, ['view', 'args']);
    const lookup = views.get(code(raw.view));
    expect(lookup, 'view', '没有此查询');
    return this.transaction(false, () => {
      const settings = this.get('SELECT site,clock FROM settings');
      expect(settings && at >= settings.clock, 'ledger_time', '未初始化或查询时钟回退');
      return lookup(this, { actor, at, site: settings.site }, raw.args);
    });
  }
}
