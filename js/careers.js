/* ============================================================
   TACOA GENERAL TRADING — careers.js
   careers.html lists open vacancies; careers.html?job=<id> shows
   one vacancy with its application form (sent to the
   submit-application edge function).
   ============================================================ */

(function () {
  'use strict';

  var cfg = window.TACOA_SUPABASE || {};
  var app = document.getElementById('careers-app');
  var jobId = new URLSearchParams(location.search).get('job');
  var DEFAULT_EMAIL = 'info@tacoatrading.com';
  var DEFAULT_PHONE = '+263 78 878 7922';
  var MAX_FILE = 5 * 1024 * 1024;
  var MAX_TOTAL = 15 * 1024 * 1024;
  var MAX_FILES = 6;
  var ALLOWED = ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];

  // Builds DOM nodes with text only (never innerHTML), so posted text cannot inject markup.
  function el(tag, attrs) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') node.className = v;
      else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }
  function append(node, kid) {
    if (Array.isArray(kid)) { kid.forEach(function (k) { append(node, k); }); return; }
    if (kid === null || kid === undefined || kid === false) return;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }

  function svg(path) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = path; // static icon markup only
    return s;
  }
  var ICONS = {
    pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/><circle cx="12" cy="10" r="3"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    wa: '<path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/>',
    mail: '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
    link: '<path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/>',
    check: '<polyline points="20 6 9 17 4 12"/>'
  };

  // ---------------------------------------------------------------- text

  // Strips bullets pasted from Word/WhatsApp ("", "•", "-", "*"...).
  function cleanLine(s) { return String(s).replace(/^[\s\u2022\u25CF\u25AA\u25E6\u2023\u2043\u00B7\uF0B7\uF0A7\uF0D8\uF076*\-–—>]+/, '').trim(); }
  function lines(text) { return String(text || '').split(/\r?\n/).map(cleanLine).filter(Boolean); }

  // "Certification: Journeyman Card..." shows the part before the colon in bold.
  function bulletList(text) {
    return el('ul', { class: 'job-list' }, lines(text).map(function (l) {
      var m = l.match(/^([^:]{2,40}):\s+(.+)$/);
      return el('li', {}, m ? [el('strong', {}, m[1] + ':'), ' ' + m[2]] : l);
    }));
  }
  function paragraphs(text) { return lines(text).map(function (l) { return el('p', {}, l); }); }

  function parseDay(d) { var p = String(d).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function longDate(d) { return parseDay(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); }
  function closingText(d) {
    if (!d) return 'Open until filled';
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var days = Math.round((parseDay(d) - today) / 86400000);
    if (days <= 0) return 'Closes today';
    if (days === 1) return 'Closes tomorrow';
    if (days <= 7) return 'Closes in ' + days + ' days';
    return 'Apply by ' + longDate(d);
  }
  function summary(text) {
    var t = lines(text).join(' ');
    return t.length > 200 ? t.slice(0, 197).replace(/\s+\S*$/, '') + '…' : t;
  }
  function waDigits(phone) {
    var d = String(phone || '').replace(/\D/g, '');
    if (d.indexOf('00') === 0) d = d.slice(2);
    if (d.indexOf('0') === 0) d = '263' + d.slice(1);
    return d;
  }

  function tag(icon, text) { return el('span', { class: 'job-tag' }, svg(ICONS[icon]), text); }
  function jobTags(j) {
    return el('div', { class: 'job-tags' }, tag('pin', j.location), tag('clock', j.job_type), tag('cal', closingText(j.closing_date)));
  }

  // ------------------------------------------------------------------ data

  function configured() {
    return cfg.url && cfg.anonKey && cfg.url.indexOf('YOUR_PROJECT_REF') === -1;
  }

  function api(query) {
    return fetch(cfg.url + '/rest/v1/vacancies?' + query, { headers: { apikey: cfg.anonKey } }).then(function (r) {
      if (!r.ok) throw new Error('load');
      return r.json();
    });
  }

  function problem(text) {
    app.replaceChildren(el('div', { class: 'careers-empty' }, el('h3', {}, 'Something went wrong'), el('p', {}, text)));
  }

  // ------------------------------------------------------------------ list

  function noVacancies() {
    return el('div', { class: 'careers-empty' },
      el('h3', {}, 'No open positions right now'),
      el('p', {}, 'We are always keen to hear from skilled aluminium fabricators, glaziers, installers and sales staff. Send your CV and we will keep it on file for future openings.'),
      el('div', { class: 'gap-cta', style: 'justify-content:center;margin-top:20px;' },
        el('a', { class: 'btn btn-primary', href: 'mailto:' + DEFAULT_EMAIL + '?subject=' + encodeURIComponent('CV for future openings') }, 'Email your CV'),
        el('a', { class: 'btn btn-outline', href: 'https://wa.me/' + waDigits(DEFAULT_PHONE) + '?text=' + encodeURIComponent('Hi Tacoa, I would like to send my CV for future openings.'), target: '_blank', rel: 'noopener' }, 'WhatsApp us')));
  }

  function showList() {
    api('select=id,title,location,job_type,about,closing_date&order=created_at.desc').then(function (jobs) {
      app.replaceChildren(
        el('div', { class: 'section-header' },
          el('span', { class: 'label' }, 'Join Our Team'),
          el('h2', {}, 'Open Positions'),
          el('p', {}, jobs.length ? 'Choose a position to see the full details and apply online.' : 'Check back soon for new opportunities.')),
        jobs.length
          ? el('div', { class: 'jobs-list' }, jobs.map(function (j) {
              return el('a', { class: 'job-card', href: 'careers.html?job=' + encodeURIComponent(j.id) },
                el('div', { class: 'job-card-main' },
                  el('h3', {}, j.title),
                  jobTags(j),
                  j.about ? el('p', {}, summary(j.about)) : null),
                el('span', { class: 'job-card-cta' }, 'View & Apply →'));
            }))
          : noVacancies());
    }).catch(function () {
      problem('We could not load the open positions. Please refresh the page or contact us on ' + DEFAULT_PHONE + '.');
    });
  }

  // ---------------------------------------------------------------- detail

  function setHero(title) {
    document.title = title + ' — Careers | Tacoa General Trading';
    var h1 = document.getElementById('careers-title');
    var crumb = document.getElementById('careers-crumb');
    var intro = document.getElementById('careers-intro');
    if (h1) h1.textContent = title;
    if (intro) intro.textContent = 'Tacoa General Trading, Kwekwe, Zimbabwe';
    if (crumb) crumb.replaceChildren(
      el('a', { href: 'index.html' }, 'Home'), el('span', {}, '/'),
      el('a', { href: 'careers.html' }, 'Careers'), el('span', {}, '/'),
      el('span', { class: 'current' }, title));
  }

  // Google for Jobs reads this structured data.
  function jobPostingData(j) {
    var data = {
      '@context': 'https://schema.org/',
      '@type': 'JobPosting',
      title: j.title,
      description: [
        j.about, j.responsibilities && 'Key responsibilities:\n' + j.responsibilities,
        j.qualifications && 'Requirements:\n' + j.qualifications,
        j.competencies && 'Key competencies:\n' + j.competencies,
        j.benefits && 'What we offer:\n' + j.benefits
      ].filter(Boolean).join('\n\n').replace(/[<>]/g, ''),
      datePosted: String(j.created_at).slice(0, 10),
      employmentType: ({ 'Full-time': 'FULL_TIME', 'Part-time': 'PART_TIME', 'Contract': 'CONTRACTOR', 'Temporary': 'TEMPORARY', 'Internship': 'INTERN', 'Apprenticeship': 'INTERN' })[j.job_type] || 'OTHER',
      hiringOrganization: { '@type': 'Organization', name: 'Tacoa General Trading', sameAs: location.origin, logo: location.origin + '/assets/icons/icon-512.png' },
      jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', streetAddress: '913 Industrial Road', addressLocality: String(j.location).split(',')[0].trim() || 'Kwekwe', addressRegion: 'Midlands', addressCountry: 'ZW' } },
      directApply: true
    };
    if (j.closing_date) data.validThrough = j.closing_date + 'T23:59:59+02:00';
    var s = document.createElement('script');
    s.type = 'application/ld+json';
    s.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
    document.head.append(s);
  }

  function section(title, body) {
    return el('section', { class: 'job-section' }, el('h2', {}, title), body);
  }

  function showJob(id) {
    var lookup = /^[0-9a-f-]{36}$/i.test(id) ? api('select=*&id=eq.' + encodeURIComponent(id)) : Promise.resolve([]);
    lookup.then(function (rows) {
      var j = rows[0];
      if (!j) {
        app.replaceChildren(el('div', { class: 'careers-empty' },
          el('h3', {}, 'This position is no longer open'),
          el('p', {}, 'The closing date may have passed or the position has been filled.'),
          el('a', { class: 'btn btn-primary', href: 'careers.html', style: 'margin-top:16px;' }, 'See all open positions')));
        return;
      }
      setHero(j.title);
      jobPostingData(j);

      var email = j.apply_email || DEFAULT_EMAIL;
      var phone = j.apply_phone || DEFAULT_PHONE;
      var pageUrl = location.origin + location.pathname + '?job=' + encodeURIComponent(j.id);
      var shareText = 'Job opening at Tacoa General Trading: ' + j.title + ' (' + j.location + '). Details and how to apply: ' + pageUrl;

      var copyBtn = el('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: function () {
        (navigator.clipboard ? navigator.clipboard.writeText(pageUrl) : Promise.reject()).then(function () {
          copyBtn.lastChild.textContent = 'Link copied';
        }, function () { window.prompt('Copy this link:', pageUrl); });
      } }, svg(ICONS.link), el('span', {}, 'Copy link'));

      app.replaceChildren(el('article', { class: 'job-detail' },
        el('a', { class: 'job-back', href: 'careers.html' }, '← All open positions'),
        el('header', { class: 'job-head' },
          el('div', {}, el('span', { class: 'label' }, 'Tacoa General Trading'), el('h2', {}, j.title), jobTags(j)),
          el('div', { class: 'job-actions' },
            el('a', { class: 'btn btn-primary', href: '#apply' }, 'Apply now'),
            el('a', { class: 'btn btn-outline btn-sm', href: 'https://wa.me/?text=' + encodeURIComponent(shareText), target: '_blank', rel: 'noopener' }, svg(ICONS.wa), el('span', {}, 'Share on WhatsApp')),
            copyBtn)),
        j.about ? section('About the Role', paragraphs(j.about)) : null,
        lines(j.responsibilities).length ? section('Key Responsibilities', bulletList(j.responsibilities)) : null,
        lines(j.qualifications).length ? section('Required Qualifications & Experience', bulletList(j.qualifications)) : null,
        lines(j.competencies).length ? section('Key Competencies', bulletList(j.competencies)) : null,
        lines(j.benefits).length ? section('What We Offer', bulletList(j.benefits)) : null,
        section('How to Apply', [
          lines(j.how_to_apply).length ? paragraphs(j.how_to_apply)
            : el('p', {}, 'Send your CV, copies of relevant qualifications and photos or references of recent work to:'),
          el('ul', { class: 'job-contact' },
            el('li', {}, svg(ICONS.mail), el('span', {}, 'Email: '), el('a', { href: 'mailto:' + email + '?subject=' + encodeURIComponent('Application: ' + j.title) }, email)),
            el('li', {}, svg(ICONS.wa), el('span', {}, 'WhatsApp / enquiries: '), el('a', { href: 'https://wa.me/' + waDigits(phone) + '?text=' + encodeURIComponent('Hi Tacoa, I am interested in the ' + j.title + ' position.'), target: '_blank', rel: 'noopener' }, phone)),
            el('li', {}, svg(ICONS.cal), el('span', {}, 'Application deadline: '), el('strong', {}, j.closing_date ? longDate(j.closing_date) : 'Open until filled'))),
          el('p', { class: 'job-apply-online' }, 'Or apply online in a few minutes using the form below.')
        ]),
        applyForm(j)));
      if (location.hash === '#apply') document.getElementById('apply').scrollIntoView();
    }).catch(function () {
      problem('We could not load this position. Please refresh the page or contact us on ' + DEFAULT_PHONE + '.');
    });
  }

  // ------------------------------------------------------------------ form

  function ext(name) { return String(name).split('.').pop().toLowerCase(); }
  function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

  // Phone photos are often 3-8 MB; shrink them before upload to save mobile data.
  function shrinkImage(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.5 * 1048576 || !window.createImageBitmap) return Promise.resolve(file);
    return createImageBitmap(file).then(function (img) {
      var scale = Math.min(1, 2000 / Math.max(img.width, img.height));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
    }).then(function (blob) {
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    }).catch(function () { return file; });
  }

  function field(label, input, full, hint) {
    return el('div', { class: 'form-group' + (full ? ' full' : '') },
      el('label', { for: input.id }, label), input, hint ? el('small', { class: 'form-hint' }, hint) : null);
  }

  function applyForm(j) {
    var accept = '.pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.heic,.heif';
    var name = el('input', { type: 'text', id: 'a-name', name: 'fullName', required: true, maxlength: '120', autocomplete: 'name', placeholder: 'e.g. Tendai Moyo' });
    var phone = el('input', { type: 'tel', id: 'a-phone', name: 'phone', required: true, maxlength: '40', autocomplete: 'tel', placeholder: '+263 7XX XXX XXX' });
    var email = el('input', { type: 'email', id: 'a-email', name: 'email', maxlength: '200', autocomplete: 'email', placeholder: 'you@example.com' });
    var town = el('input', { type: 'text', id: 'a-town', name: 'location', maxlength: '120', autocomplete: 'address-level2', placeholder: 'e.g. Kwekwe, Gweru…' });
    var exp = el('select', { id: 'a-exp', name: 'experience' },
      el('option', { value: '' }, 'Select…'),
      ['Less than 1 year', '1–2 years', '3–5 years', '5–10 years', 'More than 10 years'].map(function (o) { return el('option', { value: o }, o); }));
    var msg = el('textarea', { id: 'a-msg', name: 'message', rows: '5', maxlength: '5000', placeholder: 'Briefly tell us about your experience, the kind of projects you have worked on and when you could start.' });
    var cv = el('input', { type: 'file', id: 'a-cv', name: 'cv', required: true, accept: accept });
    var docs = el('input', { type: 'file', id: 'a-docs', name: 'documents', multiple: true, accept: accept });
    var consent = el('input', { type: 'checkbox', id: 'a-consent', name: 'consent', value: 'yes', required: true });
    var trap = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' });
    var error = el('div', { class: 'form-alert', role: 'alert', hidden: true });
    var submit = el('button', { type: 'submit', class: 'btn btn-primary', style: 'width:100%;justify-content:center;font-size:1rem;padding:16px;' }, 'Submit Application');

    function fail(text) { error.textContent = text; error.hidden = false; error.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }

    var form = el('form', { onsubmit: function (e) {
      e.preventDefault();
      error.hidden = true;
      if (!configured()) { fail('Online applications are not available yet. Please email your CV to ' + (j.apply_email || DEFAULT_EMAIL) + '.'); return; }

      var picked = [].concat(cv.files[0] ? [cv.files[0]] : [], Array.prototype.slice.call(docs.files));
      if (!picked.length) { fail('Please attach your CV.'); return; }
      if (picked.length > MAX_FILES) { fail('Please attach no more than ' + MAX_FILES + ' files in total (your CV plus up to ' + (MAX_FILES - 1) + ' others).'); return; }
      var bad = picked.filter(function (f) { return ALLOWED.indexOf(ext(f.name)) === -1; })[0];
      if (bad) { fail('"' + bad.name + '" is not a supported file. Please use PDF, Word (DOC/DOCX) or photos (JPG/PNG).'); return; }

      submit.disabled = true;
      submit.textContent = 'Preparing files…';
      Promise.all(picked.map(shrinkImage)).then(function (files) {
        var big = files.filter(function (f) { return f.size > MAX_FILE; })[0];
        if (big) throw new Error('"' + big.name + '" is ' + mb(big.size) + '. Each file must be 5 MB or less.');
        var total = files.reduce(function (s, f) { return s + f.size; }, 0);
        if (total > MAX_TOTAL) throw new Error('Your files add up to ' + mb(total) + '. Please keep the total under 15 MB.');

        var data = new FormData();
        data.append('vacancyId', j.id);
        [name, phone, email, town, exp, msg, trap].forEach(function (i) { data.append(i.name, i.value.trim()); });
        data.append('consent', consent.checked ? 'yes' : '');
        data.append('cv', files[0]);
        files.slice(1).forEach(function (f) { data.append('documents', f); });

        submit.textContent = 'Sending application…';
        return fetch(cfg.url + '/functions/v1/submit-application', {
          method: 'POST',
          headers: { apikey: cfg.anonKey, Authorization: 'Bearer ' + cfg.anonKey },
          body: data
        }).then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (out) {
            if (!res.ok || !out.ok) throw new Error(out.error || 'Your application could not be sent. Please try again.');
          });
        }, function () {
          throw new Error('Your application could not be sent. Check your internet connection and try again.');
        });
      }).then(function () {
        form.replaceWith(el('div', { class: 'apply-success' },
          el('div', { class: 'apply-success-icon' }, svg(ICONS.check)),
          el('h3', {}, 'Application received!'),
          el('p', {}, 'Thank you, ' + name.value.trim().split(' ')[0] + '. We have received your application for ' + j.title + '. Shortlisted candidates will be contacted by phone or email.')));
      }).catch(function (err) {
        fail(err.message);
        submit.disabled = false;
        submit.textContent = 'Submit Application';
      });
    } },
      el('div', { class: 'form-grid' },
        field('Full Name *', name),
        field('Phone / WhatsApp *', phone),
        field('Email Address', email),
        field('Where do you live?', town),
        field('Relevant experience', exp, true),
        field('About you', msg, true),
        field('Your CV *', cv, true, 'PDF, Word or a clear photo. Max 5 MB.'),
        field('Qualifications & project photos', docs, true, 'Optional: trade certificates, references and photos of recent work. Up to ' + (MAX_FILES - 1) + ' files, 5 MB each.')),
      el('div', { class: 'hp-field', 'aria-hidden': 'true' }, el('label', {}, 'Website', trap)),
      el('label', { class: 'form-check', for: 'a-consent' }, consent,
        el('span', {}, 'I confirm the information is true and I agree that Tacoa General Trading may keep my details and documents to assess my application.')),
      error,
      el('div', { style: 'margin-top:20px;' }, submit));

    return el('section', { class: 'contact-form-wrap apply-card', id: 'apply' },
      el('h2', {}, 'Apply for this position'),
      el('p', { class: 'apply-intro' }, 'Fill in your details and attach your CV. It takes about 3 minutes.'),
      form);
  }

  // ------------------------------------------------------------------ start

  if (!app) return;
  if (!configured()) { problem('Online applications are not set up yet. Please email your CV to ' + DEFAULT_EMAIL + '.'); return; }
  if (jobId) showJob(jobId); else showList();
})();
