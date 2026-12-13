/* ProEase Labs - quotation stage, invoice due dates and follow-up remarks for the admin console.
   Pure functions, no DOM: admin.js uses them and tools/test_customers.js tests them in Node.
   Dates are Malaysia calendar days (yyyy-mm-dd). The sheet script uses the same rules
   (invoiceDueYmd_ in Payments.gs), so the console and the invoice PDF show the same due date. */
(function (root) {
  'use strict';
  var DAY = 86400000;

  function ymdKL(d) { return new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10); }
  function normYmd(v) {
    var t = String(v == null ? '' : v).replace(/^'/, '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    if (!t) return '';
    var d = new Date(t);
    return isNaN(d.getTime()) ? '' : ymdKL(d);
  }
  function addDays(ymd, n) { return ymdKL(new Date(new Date(ymd + 'T12:00:00+08:00').getTime() + n * DAY)); }
  function daysBetween(fromYmd, toYmd) { return Math.round((new Date(toYmd + 'T12:00:00+08:00') - new Date(fromYmd + 'T12:00:00+08:00')) / DAY); }
  function prettyDay(ymd) {
    if (!ymd) return '';
    var d = new Date(ymd + 'T12:00:00+08:00');
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' });
  }

  /** Last day a quotation can be accepted (Valid_Until, or created + validity days for older rows). */
  function validUntil(q) {
    var v = normYmd(q.Valid_Until);
    if (v) return v;
    var created = normYmd(q.Created_At);
    return created ? addDays(created, Math.max(1, Number(q.Validity_Days) || 14)) : '';
  }

  function isAccepted(q) { return !!String(q.Accepted_At || '').trim() || q.Payment_Status === 'Paid'; }

  /** draft | sent | expired | closed | accepted | paid */
  function stage(q, today) {
    if (q.Payment_Status === 'Paid') return 'paid';
    if (isAccepted(q)) return 'accepted';
    if (/^(cancelled|declined)$/i.test(String(q.Status || ''))) return 'closed';
    var until = validUntil(q);
    if (until && today && until < today) return 'expired';
    if (String(q.Sent_At || '').trim() || /^(emailed|invoiced|sent|shared on whatsapp)$/i.test(String(q.Status || ''))) return 'sent';
    return 'draft';
  }

  /** Invoice due date. Due_Date is stamped on acceptance; older invoices keep the pay-by date printed on them (valid until). */
  function dueDate(q, defaultDays) {
    var due = normYmd(q.Due_Date);
    if (due) return due;
    var until = validUntil(q);
    if (until) return until;
    var accepted = normYmd(q.Accepted_At);
    return accepted ? addDays(accepted, defaultDays == null ? 7 : Number(defaultDays)) : '';
  }

  /**
   * Due state of an invoice on a given day.
   * alert is true (red mark) when it is not paid, no payment claim is waiting for checking, and
   * the due date is tomorrow, today or past.
   */
  function dueInfo(q, today, defaultDays) {
    if (!isAccepted(q)) return { state: 'none', alert: false, label: '' };
    if (q.Payment_Status === 'Paid') return { state: 'paid', alert: false, label: 'Paid' };
    var due = dueDate(q, defaultDays);
    if (!due) return { state: 'ok', alert: false, label: 'Unpaid' };
    var left = daysBetween(today, due);
    if (q.Payment_Status === 'Pending Verification') return { state: 'review', alert: false, due: due, daysLeft: left, label: 'Payment claim to check · due ' + prettyDay(due) };
    if (left < 0) return { state: 'overdue', alert: true, due: due, daysLeft: left, label: 'Overdue by ' + (-left) + (left === -1 ? ' day' : ' days') + ' (due ' + prettyDay(due) + ')' };
    if (left === 0) return { state: 'due-today', alert: true, due: due, daysLeft: 0, label: 'Due today' };
    if (left === 1) return { state: 'due-tomorrow', alert: true, due: due, daysLeft: 1, label: 'Due tomorrow (' + prettyDay(due) + ')' };
    return { state: 'ok', alert: false, due: due, daysLeft: left, label: 'Due ' + prettyDay(due) + ' · ' + left + ' days left' };
  }

  /** Remark for a quotation that is sent (or still a draft) and not accepted. null when none applies. */
  function followUp(q, today) {
    var st = stage(q, today);
    if (st !== 'sent' && st !== 'draft') return null;
    var since = normYmd(q.Sent_At) || normYmd(q.Created_At);
    var days = since && today ? daysBetween(since, today) : 0;
    var when = days <= 0 ? 'today' : (days === 1 ? 'yesterday' : days + ' days ago');
    var text = st === 'sent'
      ? 'Not accepted yet · sent ' + when + ' · valid until ' + prettyDay(validUntil(q))
      : 'Draft · not sent yet · valid until ' + prettyDay(validUntil(q));
    return { stage: st, days: days, due: days >= 3, text: text };
  }

  var api = { ymdKL: ymdKL, normYmd: normYmd, addDays: addDays, daysBetween: daysBetween, validUntil: validUntil, isAccepted: isAccepted, stage: stage, dueDate: dueDate, dueInfo: dueInfo, followUp: followUp };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Billing = api;
})(typeof window !== 'undefined' ? window : this);
