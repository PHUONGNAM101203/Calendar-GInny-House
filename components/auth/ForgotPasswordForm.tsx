"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import {
  MailIcon,
  KeyRoundIcon,
  LockIcon,
  Loader2Icon,
  ArrowRightIcon,
  CheckCircle2Icon,
} from "lucide-react";
import { getRecoveryStepAction, resetPasswordWithPinAction } from "@/actions/pin-recovery";
import { pinResetSchema, pinStepSchema, type PinResetInput, type PinStepInput } from "@/lib/validations/pin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type Step = "email" | "enter_pin" | "set_pin" | "done";

const DESCRIPTIONS: Record<Step, string> = {
  email: "Nhập email bạn dùng để đăng nhập.",
  enter_pin: "Nhập mã PIN 6 số của bạn và đặt mật khẩu mới.",
  set_pin: "Bạn chưa có mã PIN. Hãy đặt PIN 6 số (dùng cho những lần quên sau) và mật khẩu mới.",
  done: "Mật khẩu đã được đặt lại.",
};

export default function ForgotPasswordForm() {
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [serverError, setServerError] = useState("");

  return (
    <Card className="relative overflow-hidden rounded-2xl bg-card/90 shadow-2xl shadow-black/20 ring-white/15 backdrop-blur-xl">
      <span className="absolute inset-x-0 top-0 h-1 bg-primary" />
      <CardHeader>
        <CardTitle className="text-2xl">Quên mật khẩu</CardTitle>
        <CardDescription>{DESCRIPTIONS[step]}</CardDescription>
      </CardHeader>
      <CardContent>
        {step === "email" && (
          <EmailStep
            serverError={serverError}
            setServerError={setServerError}
            onNext={(nextEmail, nextStep) => {
              setEmail(nextEmail);
              setStep(nextStep);
            }}
          />
        )}
        {(step === "enter_pin" || step === "set_pin") && (
          <PinStep
            email={email}
            settingNewPin={step === "set_pin"}
            serverError={serverError}
            setServerError={setServerError}
            onBack={() => {
              setServerError("");
              setStep("email");
            }}
            onDone={() => setStep("done")}
          />
        )}
        {step === "done" && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-success/30 bg-success/10 p-3">
              <CheckCircle2Icon className="mt-0.5 size-5 shrink-0 text-success" />
              <p className="text-sm">Đã đặt lại mật khẩu. Bạn có thể đăng nhập bằng mật khẩu mới.</p>
            </div>
            <Button asChild className="w-full">
              <Link href="/login">Đăng nhập</Link>
            </Button>
          </div>
        )}
        {step !== "done" && (
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Nhớ ra rồi?{" "}
            <Link href="/login" className="font-medium text-foreground underline underline-offset-4">
              Đăng nhập
            </Link>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function EmailStep({
  serverError,
  setServerError,
  onNext,
}: {
  serverError: string;
  setServerError: (v: string) => void;
  onNext: (email: string, step: "enter_pin" | "set_pin") => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<PinStepInput>({ resolver: zodResolver(pinStepSchema) });

  async function onSubmit(values: PinStepInput) {
    setServerError("");
    const result = await getRecoveryStepAction(values);
    if (!result.ok) {
      setServerError(result.error);
      return;
    }
    onNext(values.email, result.data.step);
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <div className="relative">
          <MailIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="ban@ginnyhouse.edu.vn"
            className="pl-9"
            {...register("email")}
          />
        </div>
        {errors.email && <p className="text-sm text-destructive">{errors.email.message}</p>}
      </div>

      {serverError && <p className="text-sm text-destructive">{serverError}</p>}

      <Button type="submit" className="w-full gap-2" disabled={isSubmitting}>
        {isSubmitting ? (
          <>
            <Loader2Icon className="size-4 animate-spin" />
            Đang kiểm tra...
          </>
        ) : (
          <>
            Tiếp tục
            <ArrowRightIcon className="size-4" />
          </>
        )}
      </Button>
    </form>
  );
}

function PinStep({
  email,
  settingNewPin,
  serverError,
  setServerError,
  onBack,
  onDone,
}: {
  email: string;
  settingNewPin: boolean;
  serverError: string;
  setServerError: (v: string) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<PinResetInput>({
    resolver: zodResolver(pinResetSchema),
    defaultValues: { email },
  });

  async function onSubmit(values: PinResetInput) {
    setServerError("");
    const result = await resetPasswordWithPinAction({
      ...values,
      email,
      confirm_pin: settingNewPin ? values.confirm_pin : undefined,
    });
    if (!result.ok) {
      setServerError(result.error);
      return;
    }
    onDone();
  }

  const pinProps = {
    type: "password" as const,
    inputMode: "numeric" as const,
    maxLength: 6,
    autoComplete: "off",
    placeholder: "••••••",
    className: "pl-9 tracking-[0.4em]",
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      <div className="space-y-1.5">
        <Label>Email</Label>
        <Input value={email} disabled />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="pin">{settingNewPin ? "PIN mới (6 số)" : "Mã PIN (6 số)"}</Label>
        <div className="relative">
          <KeyRoundIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id="pin" {...pinProps} {...register("pin")} />
        </div>
        {errors.pin && <p className="text-sm text-destructive">{errors.pin.message}</p>}
      </div>

      {settingNewPin && (
        <div className="space-y-1.5">
          <Label htmlFor="confirm_pin">Nhập lại PIN</Label>
          <div className="relative">
            <KeyRoundIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input id="confirm_pin" {...pinProps} {...register("confirm_pin")} />
          </div>
          {errors.confirm_pin && <p className="text-sm text-destructive">{errors.confirm_pin.message}</p>}
          <p className="text-xs text-muted-foreground">
            Hãy nhớ PIN này: những lần quên mật khẩu sau, bạn cần đúng PIN mới đặt lại được.
          </p>
        </div>
      )}

      {!settingNewPin && (
        <p className="-mt-2 text-xs text-muted-foreground">
          Quên PIN? Nhờ Tổng Giám Đốc hoặc Kỹ thuật xoá PIN để đặt lại.
        </p>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="password">Mật khẩu mới</Label>
        <div className="relative">
          <LockIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            className="pl-9"
            {...register("password")}
          />
        </div>
        {errors.password && <p className="text-sm text-destructive">{errors.password.message}</p>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="confirm_password">Nhập lại mật khẩu mới</Label>
        <div className="relative">
          <LockIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="confirm_password"
            type="password"
            autoComplete="new-password"
            className="pl-9"
            {...register("confirm_password")}
          />
        </div>
        {errors.confirm_password && (
          <p className="text-sm text-destructive">{errors.confirm_password.message}</p>
        )}
      </div>

      {serverError && <p className="text-sm text-destructive">{serverError}</p>}

      <Button type="submit" className="w-full gap-2" disabled={isSubmitting}>
        {isSubmitting ? (
          <>
            <Loader2Icon className="size-4 animate-spin" />
            Đang xử lý...
          </>
        ) : (
          "Đặt lại mật khẩu"
        )}
      </Button>
      <Button type="button" variant="ghost" className="w-full" onClick={onBack}>
        Dùng email khác
      </Button>
    </form>
  );
}
