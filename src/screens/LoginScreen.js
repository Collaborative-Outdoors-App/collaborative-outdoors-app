import { useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import AuthenticationButtons from '../components/AuthenticationButtons';
import Banner from '../components/MessageBanner';
import TextField from '../components/InputTexts';
import { common } from '../styles/theme';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth, authConfigurationError } from '../firebase/firebaseConfig';
import { authMessage } from '../firebase/authErrors';
import { ensureProfile } from '../firebase/profile';
import { isMfaRequired, startSignInVerification } from '../auth/mfaTotp';


const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


export default function LoginScreen({ navigation, route }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef(null);

  const emailError = submitted && !EMAIL_PATTERN.test(email.trim()) ? 'Enter a valid email address' : '';
  const passwordError = submitted && !password ? 'Enter your password' : '';
  
 
  const handleLogin = async () => {
    if (loading) return;
      setSubmitted(true);
      setFormError('');
    if (!EMAIL_PATTERN.test(email.trim()) || !password) return;

    if (!auth) return;

  setLoading(true);
  try {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    const profile = await ensureProfile(cred.user.uid);
    const needsOnboarding = profile !== null && !profile.onboardingComplete;
    navigation.reset({ index: 0, routes: [{ name: needsOnboarding ? 'AboutYou' : 'Home' }] });
  } catch (e) {
    if (isMfaRequired(e)) {
      try {
        await startSignInVerification(e);
        navigation.navigate('TwoStepVerification');
      } catch (e2) {
        console.log('MFA SIGNIN START:', e2.code, e2.message);
        setFormError('Could not send the verification code. Please try again.');
      }
      return;
    }
    console.log('LOGIN ERROR:', e.code, e.message);
    setFormError(e.code
      ? authMessage(e.code)
      : 'Your profile could not be synced to AWS. Check your connection and sign in again.');
  } finally {
    setLoading(false);
  }
};


  return (
    <KeyboardAvoidingView style={common.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={common.content} keyboardShouldPersistTaps="handled">
        <Text style={common.title}>Welcome back</Text>
        

        {authConfigurationError ? (
          <Banner type="error" title="Authentication unavailable" text={authConfigurationError} />
        ) : null}
        {route?.params?.expired ? (
          <Banner type="warning" title="Session expired" text="For your security, please log in again." />
        ) : null}
        {formError ? <Banner type="error" title="Could not log in" text={formError} /> : null}

        <TextField
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="you@email.com"
          error={emailError}
          autoCapitalize="none"
          keyboardType="email-address"
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <TextField
          label="Password"
          secure
          value={password}
          onChangeText={setPassword}
          placeholder="Enter your password"
          error={passwordError}
          autoCapitalize="none"
          returnKeyType="go"
          onSubmitEditing={handleLogin}
          ref={passwordRef}
        />

        <Pressable
          style={{ alignSelf: 'flex-end' }}
          onPress={() => navigation.navigate('ForgotPassword', { email: email.trim() })}>
        <Text style={common.linkText}>Forgot password?</Text>
        </Pressable>
        
        <View style={{ height: 8 }} />
        <AuthenticationButtons title="Log in" onPress={handleLogin} />

        <View style={{ flexDirection: 'row', justifyContent: 'center' }}>
          <Text style={common.subtitle}>New here? </Text>
          <Pressable onPress={() => navigation.navigate('Signup')}>
            <Text style={[common.linkText, { fontSize: 16 }]}>Create an account</Text>
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
