// The public Privacy Policy (/privacy) and Terms of Service (/terms). Google requires both for apps
// that use Google sign-in and Google data. Keep them true to what the code does: if what VEX
// collects, keeps or shares changes, change these pages in the same commit.
import { useEffect, type ReactNode } from 'react';

const UPDATED = 'December 11, 2026';
// Set VITE_SUPPORT_EMAIL in Vercel to show a contact address on these pages.
const SUPPORT = (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined)?.trim() || '';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-9">
      <h2 className="head text-xl text-ink">{title}</h2>
      <div className="mt-3 space-y-3 text-[16px] leading-relaxed text-ink">{children}</div>
    </section>
  );
}

const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} className="font-semibold text-accent underline underline-offset-2">{children}</a>
);

function Contact() {
  return SUPPORT
    ? <p>Questions, or a request about your data: email <A href={`mailto:${SUPPORT}`}>{SUPPORT}</A>.</p>
    : <p>Questions, or a request about your data: you can delete everything yourself from your profile (see above).</p>;
}

function Privacy() {
  return (
    <>
      <p>VEX builds a private daily brief from the tools you choose to connect. This page says what VEX collects, what it does with it, and how to delete it.</p>

      <Section title="What VEX keeps">
        <ul className="list-disc space-y-2 pl-5">
          <li><b>Your Google account basics</b>, from sign-in: name, email address and profile photo.</li>
          <li><b>Sign-in sessions</b>: the device and browser type and IP address, to keep you signed in and list your devices. Sessions end after 30 days.</li>
          <li><b>Your settings</b>: the name VEX calls you, your guide and design, and the items you tick off or save.</li>
          <li><b>Each day's brief</b>: the tasks, events and assignments in it, the email summary, and the sender and subject of the emails it lists. Never full email bodies.</li>
          <li><b>Access to the tools you connect</b>: the access keys (or, for Canvas and other calendars, the feed link) VEX uses to read them. These are stored encrypted.</li>
          <li><b>Usage counts</b>: how many new briefs you made each day, to apply the daily limit.</li>
        </ul>
        <p>Briefs, ticks, saved items and usage counts are deleted after 60 days.</p>
      </Section>

      <Section title="What VEX reads from your tools">
        <p>Only tools you connect, and only to read. VEX never creates, changes, sends or deletes anything in them.</p>
        <ul className="list-disc space-y-2 pl-5">
          <li><b>Todoist</b>: tasks due today or overdue.</li>
          <li><b>Trello</b>: cards due today, and the cards in a list with "in progress" in its name.</li>
          <li><b>Canvas</b>: assignments in your calendar feed for the next two weeks.</li>
          <li><b>Google Calendar</b>: today's events.</li>
          <li><b>Google Tasks</b>: tasks due today or overdue.</li>
          <li><b>Another calendar link</b> you paste (for example Moodle, Blackboard, Brightspace or Apple Calendar): today's events.</li>
          <li><b>Gmail</b>: the last 24 hours of your inbox: each email's sender, subject, labels and Gmail's short preview (about 200 characters). VEX doesn't read full email bodies or attachments.</li>
        </ul>
      </Section>

      <Section title="How VEX uses it">
        <p>Only to show you your brief. To write the summary, VEX sends today's items and the sender, subject and preview of your Primary and Updates emails to an AI model through OpenRouter, which returns the summary. Promotions, Social and Forums emails aren't sent.</p>
        <p>VEX doesn't sell your data, show ads, or use your data to train AI models. Nobody at VEX reads your data, except when you ask for help with a problem, and only as much as that needs.</p>
      </Section>

      <Section title="Who else handles it">
        <p>Only the services VEX runs on: <b>Vercel</b> (hosting), <b>Neon</b> (database), and <b>OpenRouter</b> with the AI model provider it routes to (writing the summary). The tools you connect see VEX's read requests, as with any app you connect to them.</p>
        <p>The weather card asks your browser for your location. Your browser then gets the weather from Open-Meteo and the place name from BigDataCloud directly. VEX's server never sees your location.</p>
      </Section>

      <Section title="Google user data">
        <p>VEX's use and transfer to any other app of information received from Google APIs will adhere to the <A href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</A>, including the Limited Use requirements.</p>
        <p>Google Calendar, Gmail and Google Tasks data is used only to build your brief, which only you can see. It isn't used for ads, sold, or used to train AI models, and people can't read it except as described above.</p>
      </Section>

      <Section title="Your choices">
        <ul className="list-disc space-y-2 pl-5">
          <li><b>Disconnect a tool</b>: Profile, then Connected tools, then Disconnect. VEX deletes its access key and, for Trello and Google, cancels it with the service.</li>
          <li><b>Remove VEX from your Google account</b> at any time at <A href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</A>.</li>
          <li><b>Delete your account</b>: Profile, then Your data, then Delete account. Everything above is deleted straight away. Copies may stay in the database provider's backups for a short time before they expire.</li>
        </ul>
      </Section>

      <Section title="Children">
        <p>VEX is not meant for children under 13.</p>
      </Section>

      <Section title="Changes and contact">
        <p>If this policy changes, the date at the top changes too.</p>
        <Contact />
      </Section>
    </>
  );
}

function Terms() {
  return (
    <>
      <p>By using VEX you agree to these terms. If you don't agree, don't use VEX.</p>
      <Section title="What VEX is">
        <p>VEX is a free student project that reads the tools you connect and writes a daily brief. It may change, pause or stop at any time.</p>
      </Section>
      <Section title="Check what matters">
        <p>An AI model writes part of the brief, and it can be wrong or leave things out. Always check deadlines, meetings and important emails in the original tool. VEX isn't responsible for anything missed or misread.</p>
      </Section>
      <Section title="Your account">
        <p>You sign in with your own Google account and connect only tools you're allowed to use. Keep your devices and your Canvas feed link private.</p>
      </Section>
      <Section title="Fair use">
        <p>Don't try to break, overload or get around VEX's limits, reach other people's data, or use VEX for anything unlawful. VEX can limit or end access for anyone who does.</p>
      </Section>
      <Section title="No warranty">
        <p>VEX is provided as is, without any warranty. To the extent the law allows, VEX and the people who make it aren't liable for any loss from using it.</p>
      </Section>
      <Section title="Ending">
        <p>You can stop using VEX and delete your account at any time from your profile. See the <A href="/privacy">Privacy Policy</A> for what happens to your data.</p>
      </Section>
      <Section title="Changes and contact">
        <p>If these terms change, the date at the top changes too.</p>
        <Contact />
      </Section>
    </>
  );
}

export default function Legal({ page }: { page: 'privacy' | 'terms' }) {
  const title = page === 'privacy' ? 'Privacy Policy' : 'Terms of Service';
  useEffect(() => {
    document.title = `${title} · VEX`;
    try {
      const theme = JSON.parse(localStorage.getItem('museTheme') ?? '"focus"');
      document.documentElement.dataset.theme = ['focus', 'editorial', 'night'].includes(theme) ? theme : 'focus';
    } catch { document.documentElement.dataset.theme = 'focus'; }
  }, [title]);
  return (
    <main className="mx-auto max-w-[720px] px-5 pb-20 pt-10 sm:px-8 sm:pt-14">
      <a href="/" className="font-ui text-sm font-semibold text-muted hover:text-ink">← VEX</a>
      <h1 className="head mt-6 text-[clamp(32px,6vw,48px)] leading-tight text-ink">{title}</h1>
      <p className="mt-2 font-ui text-sm text-muted">Last updated {UPDATED}</p>
      <div className="mt-8 space-y-3 text-[16px] leading-relaxed text-ink">{page === 'privacy' ? <Privacy /> : <Terms />}</div>
      <p className="mt-12 font-ui text-sm text-muted">
        <A href="/privacy">Privacy Policy</A> · <A href="/terms">Terms of Service</A>
      </p>
    </main>
  );
}
