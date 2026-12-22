// Public listing, setup, support and legal pages for TrialAgents CTIS, with the same structure, styling and URL pattern as
// Outsource's outsource-info pages (and Pipeline's pipeline-info pages). Served at ctis.trialagents.com/<section>
// (proxy.ts rewrites /about, /connectors, /support, /privacy and /terms here, and redirects the older /ctis-info/<section>)
// without signing in; linked from both plugin manifests, the OAuth resource metadata and the app.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PLUGIN_PUBLISHER_ADDRESS as address, PLUGIN_PUBLISHER_NAME as publisher } from '@/app/lib/plugin-publisher';
import styles from './information.module.css';

const email = 'contact@trialagents.com';
const base = 'https://ctis.trialagents.com/';
const pages = {
  about: {
    title: 'TrialAgents CTIS',
    description: 'Prepare CTIS clinical trial applications in ChatGPT, Claude or the TrialAgents app, and review and approve them with your team.',
    body: <>
      <p>Each submission is a project: the documents for Part I and each country’s Part II, the steps each document goes through (by default Draft, Checklist, Source QC and Style), every version with the sources and templates it used, and your team’s comments and approvals.</p>
      <p>Your assistant plans the documents from the TrialAgents planning checklists for each country, drafts them from the TrialAgents content templates and your sources, runs each document’s checklist, checks every fact against its source passage, and fills the Word template or authority form. It does not stop for questions: where only you can decide, it writes the standard default or leaves a placeholder and adds a comment. You review one final version per document, ask for a revision, or approve it. Steps such as a signature on paper are marked as done by a person.</p>
      <p>When you share a study-level file for a CTIS project, ChatGPT or Claude can save the file and its extracted text in that project. You can also upload files directly in TrialAgents CTIS. People control final approval, sharing and billing.</p>
      <p>Work as a team. Owners share a deliverable, a document or a whole project with people who can comment or can edit. Commenters read and comment. Editors can also ask for revisions and mark steps done. Only owners approve final documents, share, and manage billing. The project’s logs show every change, including those made through ChatGPT or Claude. Connect your TrialAgents account to return to the same projects in your browser or assistant.</p>
      <p>Your own projects are free. Sharing is part of the Team plan, €49 per month per owner account. A person is emailed when they are given access or mentioned in a comment, according to their notification settings. Your assistant may ask you to confirm an action according to your account and assistant settings.</p>
    </>,
  },
  connectors: {
    title: 'TrialAgents CTIS connector guide',
    description: 'Connect ChatGPT or Claude to TrialAgents CTIS and check what your account can do.',
    body: <>
      <h2>Before you connect</h2>
      <p>Use the TrialAgents account that owns your projects, or the email address a project was shared with. Your own projects are free. Sharing with reviewers needs the Team plan; the owner manages it in Billing on this website. Your assistant workspace may also require an administrator to enable connectors.</p>
      <h2 id="chatgpt">Connect ChatGPT</h2>
      <p>Open <a href="https://chatgpt.com/plugins/plugin_asdk_app_6b1882e00ca48191a6ce0adde48d9b89" target="_blank" rel="noopener noreferrer">TrialAgents CTIS in ChatGPT</a>. Choose Connect and sign in to TrialAgents. If you are setting up a custom MCP connection, select Add custom MCP server and enter <code>https://mcp.trialagents.com/ctis/chatgpt</code>. Choose OAuth and complete the sign-in prompt.</p>
      <h2 id="claude">Connect Claude</h2>
      <p>Open Customize → Connectors and select TrialAgents CTIS if available. For a custom connection, add a remote connector with <code>https://mcp.trialagents.com/ctis/claude</code>. If you are asked to choose an OAuth client for manual setup, choose automatic registration. Select Connect and sign in to TrialAgents. In Claude Code, run <code>/plugin marketplace add tarous89/trialagents_ctis</code>, then <code>/plugin install trialagents-ctis@trialagents-ctis</code>.</p>
      <p>Your assistant reads with three read-only tools (<code>open_ctis</code>, <code>read_ctis</code>, <code>get_ctis_step</code>) and saves with one, <code>save_ctis</code>. Allow each once, or set them to Always allow in the assistant’s connector settings, to let it run a whole submission. Every save is a new version or record; nothing is overwritten or deleted.</p>
      <h2>Try it in a conversation</h2>
      <p>Ask “Prepare a CTIS initial application for our study in Germany and Spain.” The plan opens in the workspace next to the conversation. Ask for changes, then say “Start.” Later, in any conversation, “Continue EX-101” picks up where the work stopped.</p>
      <h2>Access and troubleshooting</h2>
      <p>If a project is missing, check the email address you signed in with and whether its owner shared it with that address. If you can comment but not ask for revisions, ask the owner for edit access. A document marked Paused or Failed shows where its run stopped: ask your assistant to resume it. Files over 8 MB upload in the browser rather than inside an assistant; the browser accepts files up to 25 MB. For an expired sign-in, reconnect the affected assistant using its own URL above. To stop using a connector, disconnect it in that assistant’s connection settings. Saved projects remain available to authorized people.</p>
    </>,
  },
  support: {
    title: 'TrialAgents CTIS support',
    description: 'Get help with account connections, project access, documents, sharing or billing.',
    body: <>
      <p>For product support, privacy requests or a security concern, email us below. Tell us whether you were using the browser, ChatGPT or Claude, the project and document code (for example L1_SIS-ICF), what you were trying to do, and the error message if there was one. Keep passwords, access tokens, patient details and private project documents out of your message.</p>
      <p>For setup steps or help with sign-in and permissions, see the <Link href="/connectors">connector guide</Link>.</p>
    </>,
  },
  privacy: {
    title: 'TrialAgents CTIS privacy policy',
    description: 'How TrialAgents handles your account, project and document information when you use TrialAgents CTIS in a browser, ChatGPT or Claude.',
    body: <>
      <h2>Who handles your information</h2>
      <p>{publisher}, {address}, operates TrialAgents CTIS. Use the email below for privacy requests. The owner of a project controls who it is shared with and can help with requests about that project’s content.</p>
      <h2>What we process and why</h2>
      <p>We use account names, email addresses and sign-in information to give you access. We store the projects you and your assistant save so your team can prepare a submission together: plans, document versions, checklists, findings, comments and approvals, the names and versions of the sources and templates used, and the files you upload, with their extracted text so your assistant can search and quote them. In ChatGPT, an attached file is fetched from ChatGPT’s file storage only when you ask to add it. The logs record who changed what and when, including changes made through ChatGPT or Claude.</p>
      <p>When an owner shares an item, we store the recipient’s email address to give them access and to tell them. If you contact support, we use the information you send to respond. For the Team plan, we process customer and subscription identifiers, subscription status and billing events to manage access. Stripe handles payment details during website checkout.</p>
      <h2>Who receives information</h2>
      <p>People an owner shares with see only what was shared with them. When you use ChatGPT, OpenAI receives the tool results returned to that conversation. When you use Claude, Anthropic receives them. TrialAgents CTIS processes the inputs the assistant sends to its tools. The assistant provider’s terms and account settings govern its handling of your conversation.</p>
      <p>Hosting and authentication providers help run the service. Resend delivers emails to a person given access to a project and, if their notification settings allow it, to a person mentioned in a comment; these emails can include project and document names and the text of the comment. TrialAgents CTIS is for regulatory documents: keep identifiable patient data out of it.</p>
      <h2>How long information is kept</h2>
      <p>Projects are kept until removed. Versions, comments and logs stay with the project so every document can be traced; archiving a project removes it from use without rewriting its history. Log entries have no automatic expiry in the application. Disconnecting an assistant ends its connection and preserves saved projects.</p>
      <p>The database, including uploaded files, is hosted by Render in Frankfurt. Render’s rolling point-in-time recovery window is up to seven days. That window applies to provider-managed recovery copies. Contact us to delete a project, an uploaded file or your account, or to ask what remains in history or backups.</p>
      <h2>Your choices and rights</h2>
      <p>You can change notification settings, stop sharing, disconnect an assistant, or ask for access, correction, erasure, restriction, objection or a portable copy of your personal data, as applicable. Email us to request deletion or to ask what remains in history or backups. You may also lodge a complaint with your data protection authority, including the <a href="https://www.datenschutz-berlin.de/buergerinnen-und-buerger/beschwerde/">Berlin data protection authority</a>.</p>
    </>,
  },
  terms: {
    title: 'TrialAgents CTIS terms of service',
    description: 'These terms cover use of TrialAgents CTIS in a browser and through its ChatGPT and Claude connectors.',
    body: <>
      <p>TrialAgents CTIS is operated by {publisher}, {address}. By using TrialAgents CTIS you agree to these terms. If you act for an organization, you must have authority to do so.</p>
      <p>Use TrialAgents CTIS for lawful professional regulatory work with material you have the right to process. Protect your credentials and respect what others share with you. You retain rights to your submitted material. TrialAgents retains rights to its software, planning checklists, content templates and styling.</p>
      <p>Review documents, checklists and findings produced with an assistant before relying on them; they can be incomplete or wrong. Approving a final document and submitting it to the authorities remain your decisions, and country requirements change: check current national requirements before submission. Your own projects are free. Sharing requires the Team plan at €49 per month per owner account, billed monthly; owners manage it through the web app’s Billing page, and sharing continues until the end of the paid period. The website checkout and any separate purchase agreement govern purchases made there.</p>
      <p>We aim to provide reliable access. Service availability and generated results vary. Your mandatory legal rights and any separate written agreement continue to apply.</p>
    </>,
  },
} as const;

type PageProps = { params: Promise<{ section: string }> };

function getPage(section: string) {
  if (!Object.hasOwn(pages, section)) notFound();
  return pages[section as keyof typeof pages];
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { section } = await params;
  const { title, description } = getPage(section);
  const url = base + section;
  return {
    title, description, alternates: { canonical: url },
    openGraph: { title, description, url, siteName: 'TrialAgents CTIS', type: 'website' },
    twitter: { card: 'summary', title, description },
  };
}

export default async function CtisInformation({ params }: PageProps) {
  const { section } = await params;
  const page = getPage(section);
  return (
    <main className={styles.page}>
      <article className={styles.article} aria-labelledby="information-title">
        <header>
          <p className={styles.publisher}>TrialAgents CTIS · {publisher}</p>
          <h1 id="information-title">{page.title}</h1>
        </header>
        <div className={styles.copy}>
          <p>{page.description}</p>
          {(section === 'privacy' || section === 'terms') && <p><small>Updated <time dateTime="2026-12-08">8 December 2026</time></small></p>}
          {page.body}
          <p><a href={'mailto:' + email}>{email}</a></p>
        </div>
        <nav className={styles.links} aria-label="TrialAgents CTIS information">
          {Object.entries(pages).filter(([id]) => id !== section).map(([id, info]) => (
            <Link key={id} href={'/' + id}>{info.title}</Link>
          ))}
          {/* The app is a route handler, not a Next page: load it in full. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/">Open TrialAgents app</a>
        </nav>
      </article>
    </main>
  );
}
