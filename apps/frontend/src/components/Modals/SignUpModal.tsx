import React, { useState } from 'react';
import { Modal, Button, Form } from 'react-bootstrap';
import './SignUpModal.css';
import { useTheme } from '../../hooks/useTheme';
import { Formik, Field } from 'formik';
import * as Yup from 'yup';
import CircularProgress from '@mui/material/CircularProgress';

type SetLoading = (loading: boolean) => void;

interface SignUpModalProps {
  show: boolean;
  handleClose: () => void;
  handleSignUp: (email: string, password: string, setLoading: SetLoading) => void;
}

const validationSchema = Yup.object().shape({
  email: Yup.string()
    .email('Invalid email address')
    .required('Email is required'),
  password: Yup.string()
    .min(6, 'Password must be at least 6 characters')
    .required('Password is required')
});

const SignUpModal: React.FC<SignUpModalProps> = ({ show, handleClose, handleSignUp }) => {
  const { theme } = useTheme();
  const [isLoading, setIsLoading] = useState<boolean>(false);

  return (
    <Modal aria-labelledby="signupmodal-sign-up" centered show={show} onHide={handleClose} className={`sign-up-modal ${theme}`}>
      <Modal.Header closeButton>
        <Modal.Title id="signupmodal-sign-up">Sign Up</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Formik
          initialValues={{ email: '', password: '' }}
          validationSchema={validationSchema}
          onSubmit={(values, { setSubmitting }) => {
            setIsLoading(true);
            handleSignUp(values.email, values.password, setIsLoading);
            setSubmitting(false);
          }}
        >
          {({ handleSubmit, isSubmitting, errors, touched }) => (
            <Form noValidate onSubmit={handleSubmit}>
              <Form.Group controlId="formBasicEmail">
                <Form.Label>Email address</Form.Label>
                <Field
                  name="email"
                  type="email"
                  placeholder="Enter email"
                  as={Form.Control}
                  isInvalid={!!errors.email && touched.email}
                />
                <Form.Control.Feedback type="invalid">
                  {errors.email}
                </Form.Control.Feedback>
              </Form.Group>

              <Form.Group controlId="formBasicPassword" style={{ marginTop: 12 }}>
                <Form.Label>Password</Form.Label>
                <Field
                  name="password"
                  type="password"
                  placeholder="Password"
                  as={Form.Control}
                  isInvalid={!!errors.password && touched.password}
                />
                <Form.Control.Feedback type="invalid">
                  {errors.password}
                </Form.Control.Feedback>
              </Form.Group>

              <Modal.Footer>
                <Button variant="secondary" onClick={handleClose}>
                  Close
                </Button>
                <Button variant="primary" type="submit" disabled={isSubmitting || isLoading}>
                  {isLoading ? <CircularProgress size={24} className="spinner" /> : 'Sign Up'}
                </Button>
              </Modal.Footer>
            </Form>
          )}
        </Formik>
      </Modal.Body>
    </Modal>
  );
};

export default SignUpModal;