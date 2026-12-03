import { expect } from "chai";
import sinon from "sinon";
import nodemailer, { Transporter } from "nodemailer";
import { EmailServiceImpl } from "./EmailServiceImpl.js";
import { LoggerService } from "../../../../main.js";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import { ConfigService } from "@gaia-framework/config";

describe("EmailServiceImpl", () => {
  let emailService: EmailServiceImpl;
  let sendMailStub: sinon.SinonStub;
  let fakeTransporter: Transporter;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    sendMailStub = sinon.stub().resolves();
    loggerServiceStub = sinon.createStubInstance(WinstonLoggerService);
    configServiceStub = sinon.createStubInstance(ConfigService);

    fakeTransporter = { sendMail: sendMailStub } as unknown as Transporter;
    sinon.stub(nodemailer, "createTransport").returns(fakeTransporter);

    emailService = new EmailServiceImpl(loggerServiceStub, configServiceStub);
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("sendEmail", () => {
    it('renders account names and passkey labels as text while retaining the email markup', async () => {
      configServiceStub.getBoolean.withArgs('email.enabled').returns(true);
      configServiceStub.getString.withArgs('appName').returns('GAIA Framework');
      const name = '<img src=x onerror="alert(1)"> & "Alice"';
      await emailService.sendWelcomeEmail('user@example.com', name);
      await emailService.sendPasskeyEnrolledEmail('user@example.com', {
        name, label: '<strong>My key</strong>', deviceType: 'multiDevice', backedUp: true,
      });
      for (const call of sendMailStub.getCalls()) {
        expect(call.args[0].html).to.include('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;Alice&quot;');
        expect(call.args[0].html).not.to.include('<img');
      }
      const securityHtml = sendMailStub.secondCall.args[0].html;
      expect(securityHtml).to.include('&lt;strong&gt;My key&lt;/strong&gt;');
      expect(securityHtml).to.include('<strong>synced or backed up</strong>');
    });

    it('preserves ordinary Unicode account names', async () => {
      configServiceStub.getBoolean.withArgs('email.enabled').returns(true);
      await emailService.sendWelcomeEmail('user@example.com', 'Alice 🌍');
      expect(sendMailStub.firstCall.args[0].html).to.include('Hi Alice 🌍,');
    });
    it("should send an email with correct parameters", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('email.user').returns("noreply@example.com");
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const to = "user@example.com";
      const subject = "Test Subject";
      const html = "<p>Hello World</p>";

      await emailService.sendEmail(to, subject, html);

      expect(sendMailStub.calledOnce).to.equal(true);
      const mailOptions = sendMailStub.firstCall.args[0];
      expect(mailOptions.to).to.equal(to);
      expect(mailOptions.subject).to.equal(subject);
      expect(mailOptions.html).to.equal(html);
      expect(mailOptions.from).to.include("noreply@example.com");
      expect(mailOptions.from).to.include("GAIA Framework");
      expect(loggerServiceStub.debug.calledWithExactly('Sending outbound email', { subject })).to.equal(true);
      expect(loggerServiceStub.info.calledWithExactly('Outbound email sent', { subject })).to.equal(true);
      expect(loggerServiceStub.debug.getCalls().some((call) => JSON.stringify(call.args).includes(to))).to.equal(false);
      expect(loggerServiceStub.info.getCalls().some((call) => JSON.stringify(call.args).includes(to))).to.equal(false);
    });

    it("should not send an optional email if email is disabled", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(false);

      const to = "user@example.com";
      const subject = "Test Subject";
      const html = "<p>Hello World</p>";

      await emailService.sendEmail(to, subject, html);

      expect(sendMailStub.notCalled).to.equal(true);
      expect(loggerServiceStub.info.notCalled).to.equal(true);
    });

    it("should log and rethrow transport failures", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('email.user').returns("noreply@example.com");
      sendMailStub.rejects(new Error('SMTP rejected message'));

      await expect(emailService.sendEmail('user@example.com', 'Test Subject', '<p>Hello World</p>')).to.be.rejectedWith('SMTP rejected message');

      expect(loggerServiceStub.error.calledWithExactly('Outbound email delivery failed', {
        subject: 'Test Subject',
        failureCategory: 'Error',
      })).to.equal(true);
      const loggedArguments = loggerServiceStub.error.getCalls().map((call) => call.args).flat();
      expect(JSON.stringify(loggedArguments)).not.to.include('user@example.com');
      expect(JSON.stringify(loggedArguments)).not.to.include('SMTP rejected message');
    });
  });

  describe("sendConfirmationEmail", () => {
    it('fails closed before constructing a required confirmation when delivery is disabled', async () => {
      configServiceStub.getBoolean.withArgs('email.enabled').returns(false);

      await expect(emailService.sendConfirmationEmail('user@example.com', 'token'))
        .to.be.rejectedWith('Outbound email delivery is disabled.');
      expect(sendMailStub.notCalled).to.equal(true);
    });

    it("should send a confirmation email with correct link and subject", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('apiBaseUrl').returns("https://api.example.com");
      configServiceStub.getString.withArgs('apiBasePath').returns("/v1");

      const email = "user@example.com";
      const token = "abc123";
      const expectedUrl = `https://api.example.com/v1/auth/confirm?token=${token}`;

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendConfirmationEmail(email, token);

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[0]).to.equal(email);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Confirm your email");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include(expectedUrl);
      expect(html).to.include("Click <a");
      expect(html).to.include("confirm your email");
    });
  });

  describe('sendAccountEmailChangedEmail', () => {
    it('fails closed so durable notifications remain pending when delivery is disabled', async () => {
      configServiceStub.getBoolean.withArgs('email.enabled').returns(false);

      await expect(emailService.sendAccountEmailChangedEmail('user@example.com', { recipient: 'new' }))
        .to.be.rejectedWith('Outbound email delivery is disabled.');
      expect(sendMailStub.notCalled).to.equal(true);
    });
  });

  describe("sendPasswordResetEmail", () => {
    it("should send a password reset email with correct link and app name", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('frontendBaseUrl').returns("https://frontend.example.com");
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const email = "user@example.com";
      const token = "resetToken";
      const expectedUrl = `https://frontend.example.com/reset-password?token=${token}`;

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendPasswordResetEmail(email, token);

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[0]).to.equal(email);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Password Reset Request");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include(expectedUrl);
      expect(html).to.include("GAIA Framework");
      expect(html).to.include("reset your password");
    });
  });

  describe("sendWelcomeEmail", () => {
    it("should send a welcome email with correct app name and chat link", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const email = "user@example.com";
      const name = "Test User";

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendWelcomeEmail(email, name);

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[0]).to.equal(email);
      expect(sendEmailSpy.firstCall.args[1]).to.equal(`Welcome to GAIA Framework!`);
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include("GAIA Framework");
      expect(html).to.include("Welcome to");
    });
  });

  describe("sendLinkedIdentityEmail", () => {
    it("should send a linked-identity notification with the provider name", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const email = "user@example.com";
      const name = "Test User";

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendLinkedIdentityEmail(email, "discord", name);

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[0]).to.equal(email);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Discord account linked");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include("Discord");
      expect(html).to.include("GAIA Framework");
      expect(html).to.include("linked");
    });
  });

  describe("sendPasskeyEnrolledEmail", () => {
    it("should send a passkey-enrolled email with the passkey label", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendPasskeyEnrolledEmail("user@example.com", {
        name: "Test User",
        label: "Laptop",
        deviceType: 'multiDevice',
        backedUp: true,
      });

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Laptop added to your account");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include('Passkey "Laptop"');
      expect(html).to.include('Security update');
      expect(html).to.include('Review this change');
      expect(html).to.include('GAIA Framework');
      expect(html).to.include('synced or backed up');
    });
  });

  describe("sendPasskeyRevokedEmail", () => {
    it("should send a passkey-removed email with the passkey label", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendPasskeyRevokedEmail("user@example.com", {
        name: "Test User",
        label: "Work MacBook",
        deviceType: 'multiDevice',
      });

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Work MacBook removed from your account");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include('Passkey "Work MacBook"');
      expect(html).to.include('removed');
    });
  });

  describe("sendTotpEnrolledEmail", () => {
    it("should send an authenticator-app enabled email with recovery-code context", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendTotpEnrolledEmail("user@example.com", {
        name: "Test User",
        recoveryCodeCount: 2,
      });

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Authenticator app enabled");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include('Authenticator app verification was enabled');
      expect(html).to.include('2');
    });
  });

  describe("sendTotpDisabledEmail", () => {
    it("should send an authenticator-app disabled email with revoke context", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendTotpDisabledEmail("user@example.com", {
        name: "Test User",
        recoveryCodesRevoked: true,
        challengesRevoked: true,
      });

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Authenticator app disabled");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include('Authenticator app verification was disabled');
      expect(html).to.include('recovery codes were revoked');
      expect(html).to.include('pending authenticator challenges were cancelled');
    });
  });

  describe("sendTotpRecoveryCodesRegeneratedEmail", () => {
    it("should send a recovery-code regeneration email with the new code count", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendTotpRecoveryCodesRegeneratedEmail("user@example.com", {
        name: "Test User",
        recoveryCodeCount: 8,
      });

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[1]).to.equal("Authenticator recovery codes regenerated");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include('Authenticator recovery codes were regenerated');
      expect(html).to.include('8');
      expect(html).to.include('Review this change');
    });
  });

  describe("sendSuspiciousRecoveryAttemptEmail", () => {
    it("should send a suspicious recovery notification with the attempt count", async () => {
      configServiceStub.getBoolean.withArgs("email.enabled").returns(true);
      configServiceStub.getString.withArgs('appName').returns("GAIA Framework");

      const sendEmailSpy = sinon.spy(emailService, "sendEmail");

      await emailService.sendSuspiciousRecoveryAttemptEmail("user@example.com", {
        attemptCount: 4,
        windowMinutes: 30,
        name: "Test User",
        occurredAt: new Date("2026-03-30T12:00:00.000Z"),
      });

      expect(sendEmailSpy.calledOnce).to.equal(true);
      expect(sendEmailSpy.firstCall.args[0]).to.equal("user@example.com");
      expect(sendEmailSpy.firstCall.args[1]).to.equal("GAIA Framework suspicious recovery activity detected");
      const html = sendEmailSpy.firstCall.args[2];
      expect(html).to.include("4");
      expect(html).to.include("30 minutes");
      expect(html).to.include("GAIA Framework");
    });
  });
});
