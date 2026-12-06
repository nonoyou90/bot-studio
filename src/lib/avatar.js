'use strict';
// The sender avatar component, served to the browser as /assets/js/avatar.js
// and required here by the server-rendered threads. One file, so a patient
// cannot come out with one face in the inbox and another in the demo.
module.exports = require('../../public/js/avatar.js');
