"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { changePinAction } from "@/actions/pin-recovery";
import { changePinSchema, type ChangePinInput } from "@/lib/validations/pin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const pinInputProps = {
  type: "password" as const,
  inputMode: "numeric" as const,
  maxLength: 6,
  autoComplete: "off",
  placeholder: "••••••",
  className: "tracking-[0.4em]",
};

export default function ChangePinCard() {
  const [serverError, setServerError] = useState("");
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<ChangePinInput>({ resolver: zodResolver(changePinSchema) });

  async function onSubmit(values: ChangePinInput) {
    setServerError("");
    const result = await changePinAction(values);
    if (!result.ok) {
      setServerError(result.error);
      return;
    }
    toast.success("Đã lưu mã PIN");
    reset();
  }

  return (
    <Card className="shrink-0">
      <CardHeader>
        <CardTitle>Mã PIN quên mật khẩu</CardTitle>
        <CardDescription>
          PIN 6 số dùng để đặt lại mật khẩu khi bạn quên. Nhập mật khẩu hiện tại để đặt hoặc đổi PIN.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="current_password">Mật khẩu hiện tại</Label>
            <Input
              id="current_password"
              type="password"
              autoComplete="current-password"
              {...register("current_password")}
            />
            {errors.current_password && (
              <p className="text-sm text-destructive">{errors.current_password.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pin">PIN mới (6 số)</Label>
            <Input id="pin" {...pinInputProps} {...register("pin")} />
            {errors.pin && <p className="text-sm text-destructive">{errors.pin.message}</p>}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirm_pin">Nhập lại PIN</Label>
            <Input id="confirm_pin" {...pinInputProps} {...register("confirm_pin")} />
            {errors.confirm_pin && <p className="text-sm text-destructive">{errors.confirm_pin.message}</p>}
          </div>

          {serverError && <p className="text-sm text-destructive">{serverError}</p>}

          <Button type="submit" disabled={isSubmitting}>
            Lưu PIN
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
