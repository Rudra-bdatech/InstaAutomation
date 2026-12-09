// Starter knowledge for common kinds of business. Each question comes with other ways
// customers ask it (including Hinglish) and an example answer shown as a hint; the person
// writes the real answer. Unanswered questions are never added.

export interface TemplateQuestion {
  question: string;
  alts: string[];
  example: string;
}

export interface KnowledgeTemplate {
  id: string;
  name: string;
  description: string;
  questions: TemplateQuestion[];
}

const CONTACT: TemplateQuestion = {
  question: 'How can I talk to a real person?',
  alts: ['contact support', 'customer care number', 'kisi insaan se baat karni hai', 'phone number'],
  example: 'You can reply here and our team will answer, or call/WhatsApp us at +91 98xxx xxxxx (10am to 7pm, Mon to Sat).',
};

const PAYMENT: TemplateQuestion = {
  question: 'Which payment methods do you accept?',
  alts: ['can I pay with UPI', 'payment options', 'card se payment ho jayega', 'do you take cash'],
  example: 'We accept UPI, debit/credit cards and net banking. EMI is available on orders above ₹3,000.',
};

export const KNOWLEDGE_TEMPLATES: KnowledgeTemplate[] = [
  {
    id: 'general',
    name: 'Any business',
    description: 'The basics every business gets asked: hours, location, prices, payments.',
    questions: [
      {
        question: 'What do you offer?',
        alts: ['what is this', 'what services do you provide', 'aap kya karte ho', 'tell me about your business'],
        example: 'We help small businesses grow on Instagram with done-for-you content and ads.',
      },
      {
        question: 'What are your working hours?',
        alts: ['when are you open', 'timings', 'aap kab khulte ho', 'are you open on Sunday'],
        example: 'We are open 10am to 7pm, Monday to Saturday. Closed on Sundays and public holidays.',
      },
      {
        question: 'Where are you located?',
        alts: ['address', 'location', 'office kahan hai', 'how do I reach you'],
        example: 'We are at 2nd floor, ABC Plaza, MG Road, Bengaluru. Google Maps: https://maps.app.goo.gl/xxxx',
      },
      {
        question: 'How much does it cost?',
        alts: ['price', 'pricing', 'kitne ka hai', 'charges kya hai', 'rates'],
        example: 'Plans start at ₹999/month. See all prices at https://yoursite.com/pricing',
      },
      PAYMENT,
      {
        question: 'Do you offer refunds?',
        alts: ['refund policy', 'money back', 'refund milega kya', 'can I get my money back'],
        example: 'Yes, you can ask for a full refund within 7 days of purchase. Just reply here with your order ID.',
      },
      {
        question: 'Are there any discounts or offers right now?',
        alts: ['coupon code', 'discount', 'koi offer hai kya', 'promo code'],
        example: 'Use code WELCOME10 for 10% off your first order.',
      },
      {
        question: 'How do I get started?',
        alts: ['how to order', 'how to buy', 'kaise start karein', 'sign up'],
        example: 'Sign up at https://yoursite.com/start. It takes about 2 minutes and you can begin right away.',
      },
      CONTACT,
    ],
  },
  {
    id: 'course',
    name: 'Online course / coaching',
    description: 'Fees, access, certificates, live classes and refunds for courses and coaching.',
    questions: [
      {
        question: 'How much does the course cost?',
        alts: ['course fees', 'course kitne ka hai', 'fees kya hai', 'price of the course'],
        example: 'The full course is ₹4,999 one-time. No monthly fees.',
      },
      {
        question: 'What will I learn in the course?',
        alts: ['syllabus', 'curriculum', 'course mein kya sikhaoge', 'topics covered'],
        example: '8 modules: basics, content planning, reels, ads, analytics, and 3 live projects. Full syllabus: https://yoursite.com/syllabus',
      },
      {
        question: 'How long do I get access?',
        alts: ['lifetime access', 'validity', 'kitne time tak access rahega', 'course duration'],
        example: 'You get lifetime access, including all future updates. The course takes about 6 weeks at 1 hour a day.',
      },
      {
        question: 'Will I get a certificate?',
        alts: ['certificate milega', 'is it certified', 'completion certificate'],
        example: 'Yes, you get a shareable certificate after finishing all modules and the final project.',
      },
      {
        question: 'Are there live classes?',
        alts: ['live sessions', 'live class kab hoti hai', 'doubt sessions', 'is it recorded'],
        example: 'Live doubt-clearing sessions run every Saturday at 7pm IST on Zoom. Recordings are shared within a day.',
      },
      {
        question: 'Is this course right for beginners?',
        alts: ['I am a beginner', 'do I need experience', 'beginner ke liye hai kya', 'prerequisites'],
        example: 'Yes, it starts from zero. You only need a smartphone or laptop and 1 hour a day.',
      },
      {
        question: 'What language is the course in?',
        alts: ['is it in Hindi', 'language', 'hindi mein hai kya', 'English or Hindi'],
        example: 'The course is in Hinglish (Hindi + English), with English subtitles.',
      },
      {
        question: 'When does the next batch start?',
        alts: ['batch date', 'next batch kab hai', 'start date', 'can I join now'],
        example: 'You can start anytime, it is self-paced. The next live cohort starts on the 1st of every month.',
      },
      {
        question: 'Can I pay in EMI?',
        alts: ['EMI option', 'installments', 'EMI milega kya', 'pay later'],
        example: 'Yes, no-cost EMI for 3 or 6 months is available on cards and with Bajaj Finserv.',
      },
      {
        question: 'Do you offer refunds on the course?',
        alts: ['refund policy', 'refund milega kya', 'money back guarantee'],
        example: 'Yes, full refund within 7 days if you have watched less than 20% of the course.',
      },
      {
        question: 'How do I enroll?',
        alts: ['how to join', 'enroll kaise karein', 'buy the course', 'registration'],
        example: 'Enroll at https://yoursite.com/enroll. You get login details by email within 5 minutes.',
      },
      CONTACT,
    ],
  },
  {
    id: 'store',
    name: 'Online store',
    description: 'Shipping, cash on delivery, returns, sizes and order tracking for e-commerce.',
    questions: [
      {
        question: 'How long does delivery take?',
        alts: ['delivery time', 'order kab tak aayega', 'shipping time', 'when will I get my order'],
        example: 'Orders are dispatched within 24 hours and arrive in 3 to 5 working days across India.',
      },
      {
        question: 'Is shipping free?',
        alts: ['delivery charges', 'shipping cost', 'delivery free hai kya'],
        example: 'Shipping is free on orders above ₹999. Below that it is ₹49.',
      },
      {
        question: 'Do you offer cash on delivery?',
        alts: ['COD available', 'cash on delivery hai kya', 'pay on delivery'],
        example: 'Yes, COD is available on orders up to ₹5,000, with a ₹30 COD fee.',
      },
      {
        question: 'How do I track my order?',
        alts: ['order status', 'tracking link', 'mera order kahan hai', 'where is my order'],
        example: 'You get a tracking link by SMS and email once your order ships. You can also track it at https://yoursite.com/track',
      },
      {
        question: 'What is your return and exchange policy?',
        alts: ['return policy', 'exchange', 'return kaise karein', 'can I return this'],
        example: 'Free returns and exchanges within 7 days of delivery for unused items with tags. Start one at https://yoursite.com/returns',
      },
      {
        question: 'When will I get my refund?',
        alts: ['refund status', 'refund kab aayega', 'refund time'],
        example: 'Refunds reach your original payment method within 5 to 7 working days after we receive the return.',
      },
      {
        question: 'How do I choose the right size?',
        alts: ['size chart', 'what size should I buy', 'size guide', 'mera size kya hoga'],
        example: 'See the size chart on each product page. If you are between sizes, pick the larger one.',
      },
      {
        question: 'Can I cancel my order?',
        alts: ['cancel order', 'order cancel karna hai', 'how to cancel'],
        example: 'You can cancel for free before the order ships, from My Orders or by replying here with your order ID.',
      },
      {
        question: 'I received a damaged or wrong item',
        alts: ['damaged product', 'wrong item delivered', 'galat product aaya', 'item is broken'],
        example: 'Sorry about that! Reply here with your order ID and a photo, and we will send a free replacement.',
      },
      {
        question: 'Do you ship outside India?',
        alts: ['international shipping', 'do you deliver to USA', 'bahar bhejte ho kya'],
        example: 'Right now we ship only within India.',
      },
      PAYMENT,
      CONTACT,
    ],
  },
  {
    id: 'saas',
    name: 'Software / app',
    description: 'Plans, free trial, cancelling, security and integrations for software products.',
    questions: [
      {
        question: 'What does your product do?',
        alts: ['what is this app', 'how does it work', 'ye kya karta hai', 'features'],
        example: 'It lets you build lead-capture pages and send automatic emails, without any coding.',
      },
      {
        question: 'How much does it cost?',
        alts: ['pricing plans', 'kitne ka plan hai', 'subscription price', 'plans'],
        example: 'Starter is ₹499/month, Pro is ₹1,499/month. Yearly plans get 2 months free. Details: https://yoursite.com/pricing',
      },
      {
        question: 'Is there a free trial?',
        alts: ['free plan', 'trial', 'free mein try kar sakte hain', 'can I try it first'],
        example: 'Yes, a 14-day free trial with all Pro features. No card needed.',
      },
      {
        question: 'How do I cancel my subscription?',
        alts: ['cancel plan', 'subscription cancel kaise karein', 'stop billing'],
        example: 'Go to Settings, Billing, Cancel plan. You keep access until the end of the paid period.',
      },
      {
        question: 'Do you offer refunds?',
        alts: ['refund policy', 'refund milega kya', 'money back'],
        example: 'Yes, full refund within 7 days of your first payment.',
      },
      {
        question: 'Which tools does it integrate with?',
        alts: ['integrations', 'does it work with Zapier', 'connect with Slack', 'API'],
        example: 'It connects with Zapier, Slack, Google Sheets and Kit. A public API is available on the Pro plan.',
      },
      {
        question: 'Is my data safe?',
        alts: ['data security', 'privacy', 'data safe hai kya', 'where is data stored'],
        example: 'Yes. Data is encrypted in transit and at rest, stored in India, and never sold. Privacy policy: https://yoursite.com/privacy',
      },
      {
        question: 'Can I add my team members?',
        alts: ['team seats', 'multiple users', 'team ko add kar sakte hain'],
        example: 'Pro includes 3 team members. Extra members are ₹299/month each.',
      },
      {
        question: 'Do you provide a GST invoice?',
        alts: ['GST bill', 'invoice', 'tax invoice milega'],
        example: 'Yes. Add your GSTIN in Settings, Billing, and every invoice will include it.',
      },
      {
        question: 'How do I get started?',
        alts: ['sign up', 'kaise start karein', 'onboarding', 'setup'],
        example: 'Sign up at https://yoursite.com/signup and follow the 3-step setup. It takes about 5 minutes.',
      },
      CONTACT,
    ],
  },
  {
    id: 'clinic',
    name: 'Clinic / salon',
    description: 'Appointments, timings, services and prices for clinics, salons and studios.',
    questions: [
      {
        question: 'How do I book an appointment?',
        alts: ['book appointment', 'appointment kaise milega', 'booking', 'schedule a visit'],
        example: 'Book online at https://yoursite.com/book or WhatsApp us at +91 98xxx xxxxx.',
      },
      {
        question: 'What are your timings?',
        alts: ['opening hours', 'timings kya hai', 'are you open today', 'Sunday open'],
        example: 'Open 10am to 8pm every day except Tuesday.',
      },
      {
        question: 'Where are you located?',
        alts: ['address', 'clinic kahan hai', 'location', 'directions'],
        example: 'Shop 4, Green Park Market, New Delhi. Google Maps: https://maps.app.goo.gl/xxxx',
      },
      {
        question: 'What services do you offer and what do they cost?',
        alts: ['price list', 'services', 'rate list', 'haircut kitne ka hai'],
        example: 'Haircut ₹400, hair spa ₹1,200, facial from ₹1,500. Full price list: https://yoursite.com/prices',
      },
      {
        question: 'Can I cancel or reschedule my appointment?',
        alts: ['reschedule', 'appointment cancel karna hai', 'change booking time'],
        example: 'Yes, free of charge up to 2 hours before your appointment. Just reply here with the new time.',
      },
      {
        question: 'Do you accept walk-ins?',
        alts: ['walk in', 'without appointment', 'bina appointment aa sakte hain'],
        example: 'Yes, but booking is recommended on weekends to avoid waiting.',
      },
      {
        question: 'Is parking available?',
        alts: ['parking', 'parking hai kya', 'where can I park'],
        example: 'Free parking is available in the market basement.',
      },
      {
        question: 'Do you offer home service?',
        alts: ['home visit', 'ghar pe service', 'can you come home'],
        example: 'Yes, within 10 km for bookings above ₹1,500, with a ₹200 travel fee.',
      },
      {
        question: 'Are there any offers right now?',
        alts: ['discount', 'koi offer hai kya', 'packages', 'membership'],
        example: 'First visit gets 20% off. Our monthly membership includes 2 services for ₹1,999.',
      },
      PAYMENT,
      CONTACT,
    ],
  },
  {
    id: 'agency',
    name: 'Agency / services',
    description: 'Services, quotes, timelines and revisions for agencies and freelancers.',
    questions: [
      {
        question: 'What services do you offer?',
        alts: ['services', 'what do you do', 'aap kya kya karte ho'],
        example: 'Website design, Instagram management, and Meta/Google ads for small businesses.',
      },
      {
        question: 'How much do you charge?',
        alts: ['pricing', 'quote', 'charges kitne hai', 'packages'],
        example: 'Websites start at ₹25,000; social media management from ₹15,000/month. Share your needs for an exact quote.',
      },
      {
        question: 'How long does a project take?',
        alts: ['timeline', 'kitna time lagega', 'delivery time', 'turnaround'],
        example: 'A typical website takes 2 to 3 weeks from the kickoff call.',
      },
      {
        question: 'Can I see your previous work?',
        alts: ['portfolio', 'case studies', 'examples', 'pehle ka kaam dikhao'],
        example: 'Sure! See our portfolio at https://yoursite.com/work',
      },
      {
        question: 'How do we get started?',
        alts: ['next steps', 'kaise start karein', 'book a call', 'onboarding'],
        example: 'Book a free 20-minute call at https://yoursite.com/call and we will send a proposal within 48 hours.',
      },
      {
        question: 'What are your payment terms?',
        alts: ['advance payment', 'payment terms', 'kitna advance dena hoga'],
        example: '50% advance to start, 50% before final delivery. GST invoice provided.',
      },
      {
        question: 'How many revisions do I get?',
        alts: ['revisions', 'changes', 'kitne changes kar sakte hain'],
        example: 'Each phase includes 2 rounds of revisions. More can be added at ₹2,000 per round.',
      },
      {
        question: 'Do you provide support after the project?',
        alts: ['maintenance', 'after delivery support', 'baad mein support milega'],
        example: 'Yes, 30 days of free support after launch, then optional maintenance from ₹3,000/month.',
      },
      {
        question: 'Will you sign an NDA?',
        alts: ['NDA', 'contract', 'confidentiality', 'agreement'],
        example: 'Yes, we sign an NDA and a clear contract before every project.',
      },
      CONTACT,
    ],
  },
];

/** The template as a Q:/Also:/A: file that Bulk paste reads back. Empty answers are skipped. */
export function templateToText(template: KnowledgeTemplate, answers: Record<number, string> = {}): string {
  const header = [
    `# HelpAssist knowledge template: ${template.name}`,
    '#',
    '# How to use:',
    '# 1. Write your answer after each "A:". It can be several lines long.',
    '# 2. Leave A: empty for questions that don’t apply to you. They are skipped.',
    '# 3. Add more phrasings after "Also:", separated by |, if customers ask it other ways.',
    '# 4. In HelpAssist, open Knowledge, click Bulk paste, and paste this whole file.',
    '#',
    '# Tips: keep answers short and specific (exact prices, times, links).',
    '# Put long documents (full policies, manuals) under Documents instead.',
    '',
  ];
  const blocks = template.questions.map((q, i) =>
    [
      '---',
      `# Example answer: ${q.example}`,
      `Q: ${q.question}`,
      `Also: ${q.alts.join(' | ')}`,
      `A: ${answers[i]?.trim() ?? ''}`,
      '',
    ].join('\n'),
  );
  return header.join('\n') + '\n' + blocks.join('\n');
}

/**
 * A prompt for the person's AI coding agent (Claude Code, Cursor, Copilot, Antigravity...) to
 * write the knowledge file from their own project, in the Q:/Also:/A: format Bulk paste reads.
 */
export function buildKnowledgePrompt(projectName: string, template: KnowledgeTemplate | null): string {
  const lines = [
    `Write a customer-support knowledge file for "${projectName}" from this project, for an AI chatbot (HelpAssist).`,
    '',
    '## 1. Read the project first',
    'Look through everything a customer might ask about, for example:',
    '- help center / FAQ pages, docs, onboarding and "how it works" content',
    '- pricing, plans, trials, discounts and payment options',
    '- policies: refunds, cancellation, shipping/delivery, privacy, terms',
    '- contact details, support hours, locations',
    '- the main features and what each one does (from UI text, routes and components)',
    '- transactional email templates (welcome, receipt, reminders)',
    'Use only what the project actually says. Never invent prices, dates, policies, links or contact details.',
    '',
    '## 2. Create the file helpassist-knowledge.md in the project root',
    'Use exactly this plain-text format (no code fences), one block per question:',
    '',
    '---',
    '# Pricing',
    'Q: How much does the Pro plan cost?',
    'Also: pro plan price | pro kitne ka hai | cost of pro | pro plan pricing',
    'A: The Pro plan is ₹1,499/month, or ₹14,990/year. See https://example.com/pricing',
    '---',
    'Q: Is there a free trial?',
    'Also: free trial | trial milega kya | can I try it free',
    'A: Yes, 14 days with all Pro features. No card needed.',
    '',
    'Rules:',
    '- Start every block with a line containing only ---.',
    '- Q: the clearest way a customer would ask it.',
    '- Also: 3 to 6 other ways people ask it, separated by |. Include short casual versions and Hinglish',
    '  (Hindi in Latin letters, e.g. "kitne ka hai", "kaise karein") where customers would use it.',
    '- A: a short, specific, friendly answer (usually under 80 words): exact numbers, steps, and full links.',
    '  It may continue on the following lines; keep lists as "- item" lines.',
    '- One topic per block. Split big topics (e.g. one block per plan or per feature).',
    '- Group related blocks together. Name a group with a comment line placed directly after a --- line',
    '  and before its Q: line (like "# Pricing" above). Never put comments or headings after an A: answer,',
    '  because everything after A: until the next --- becomes part of that answer.',
    '- Write answers as the business speaking to a customer ("we", "you"), not about the code.',
    '- Skip anything internal (admin-only screens, environment variables, code details).',
    '- Aim for 20 to 60 blocks, depending on how much the project covers.',
  ];
  if (template) {
    lines.push(
      '',
      `## 3. Make sure these common "${template.name}" questions are covered (when the project has the answer)`,
      ...template.questions.map((q) => `- ${q.question}`),
    );
  }
  lines.push(
    '',
    `## ${template ? '4' : '3'}. Finish with a short report (in this chat, not in the file)`,
    '- how many blocks you wrote and which topics they cover',
    '- important customer questions you could NOT answer from the project, so I can fill them in myself',
    '',
    'Do not change any other files.',
  );
  return lines.join('\n');
}
