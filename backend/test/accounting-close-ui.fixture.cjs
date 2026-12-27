// Isolated render doubles: no network, browser, or real accounts.
const React = require('../../frontend/node_modules/react');
let trial;
let queries = [];
let requests = [];
const pass = ({ children }) => React.createElement(React.Fragment, null, children);
const none = () => null;
const identity = (value) => String(value ?? '');
function reset(value) { trial = value; queries = []; requests = []; }
function useQuery(options) { queries.push(options); return { data: options.queryKey[0] === 'admin-periods' ? { items: [], nextToClose: null } : trial, refetch: none }; }
function get(path) { requests.push(path); return Promise.resolve({}); }
function post() { throw new Error('Unexpected POST in render test'); }
module.exports = { reset, useQuery, get, post, getQueries: () => queries, getRequests: () => requests, errorMessage: identity, t: identity, toCsv: identity, fmtDate: identity, fmtDateTime: identity, fmtDateTimeIn: identity, formatDate: (d) => d.toISOString().slice(0, 7), money: identity };
Object.assign(module.exports, { Card: pass, CardHeader: pass, Button: pass, Badge: pass, Field: pass, Select: pass, Textarea: pass, PageHeader: none, Dialog: none, Empty: none, ErrorBox: none, PageLoader: none });
Object.assign(module.exports, { AlertTriangle: none, CheckCircle2: none, Download: none, Lock: none, LockOpen: none, Printer: none, toast: { success: none, error: none }, ACCOUNT_LABEL: {}, CLASS_LABEL: {} });
